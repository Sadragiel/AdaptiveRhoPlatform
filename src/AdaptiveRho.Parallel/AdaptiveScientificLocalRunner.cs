using System.Collections.Immutable;
using System.Collections.Concurrent;
using System.Runtime.ExceptionServices;
using System.Text.Json;

namespace AdaptiveRho.Parallel;

public sealed record LocalAdaptiveAttemptResult(CampaignStart Ticket, BoundedPartitionResult? Result,
    bool Failed, string ReceiptHash);

/// <summary>
/// Local-only host of the real fenced scientific adapter. Dispatches independent
/// in-process tasks, NOT Fargate. Uses durable intent and actual Task termination.
/// A restarted host cannot infer that a previous process has stopped.
/// </summary>
public sealed class AdaptiveScientificLocalRunner(LocalAdaptiveSessionStore store, Func<long> clock)
{
    private AdaptiveSessionCommand Command(AdaptiveCampaignSession s, string operation) =>
        new("local-" + Guid.NewGuid().ToString("N"), s.Revision, operation,
            s.Campaign.Boundary.Plan.PlanHash, clock());

    public async Task<ImmutableArray<LocalAdaptiveAttemptResult>> DrainEpochAsync(
        Func<BoundedCampaignState, CampaignStart, CancellationToken, Task<BoundedPartitionResult>> execute,
        Action<BoundedPartitionResult> verifyResult, CancellationToken cancellationToken = default)
    {
        if (store.Read().Telemetry is not null) throw new InvalidOperationException("Observed sessions must use the observed runner.");
        return await DrainCoreAsync((s, t, _, c) => execute(s, t, c), verifyResult, null, null, cancellationToken);
    }

    /// <summary>Local measured path: real progress -> atomic round -> controller -> drain.
    /// Cost is supplied by a trusted host estimator, never by a worker report.</summary>
    public async Task<ImmutableArray<LocalAdaptiveAttemptResult>> DrainObservedEpochAsync(
        Func<BoundedCampaignState, CampaignStart, Func<BoundedPartitionProgress, CancellationToken, ValueTask>,
            CancellationToken, Task<BoundedPartitionResult>> execute,
        Action<BoundedPartitionResult> verifyResult, Func<long> millisecondClock,
        Func<AdaptiveCampaignSession, decimal> estimateCost, CancellationToken cancellationToken = default)
    {
        if (store.Read().Telemetry is null) throw new InvalidOperationException("Observed session required.");
        return await DrainCoreAsync(execute, verifyResult, millisecondClock, estimateCost, cancellationToken);
    }

    private async Task<ImmutableArray<LocalAdaptiveAttemptResult>> DrainCoreAsync(
        Func<BoundedCampaignState, CampaignStart, Func<BoundedPartitionProgress, CancellationToken, ValueTask>,
            CancellationToken, Task<BoundedPartitionResult>> execute,
        Action<BoundedPartitionResult> verifyResult, Func<long>? millisecondClock,
        Func<AdaptiveCampaignSession, decimal>? estimateCost, CancellationToken cancellationToken)
    {
        var completed = ImmutableArray.CreateBuilder<LocalAdaptiveAttemptResult>();
        if (store.Read().Campaign.ActiveReservations != 0)
            throw new InvalidOperationException("Unresolved prior tasks require reconciliation, not automatic redispatch.");
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var state = store.Read(); var campaign = state.Campaign; var plan = campaign.Boundary.Plan;
            if (state.Cancelled || !campaign.Boundary.MayAdmitWork || campaign.Closures.Any(c => c.EpochId == plan.Parameters.EpochId))
                return completed.ToImmutable();
            var pending = Enumerable.Range(0, plan.LogicalPartitions).Where(p =>
                !campaign.Starts.Any(s => s.EpochId == plan.Parameters.EpochId && s.Partition == p && s.Outcome == PartitionOutcome.Succeeded)).ToArray();
            if (pending.Length == 0) return completed.ToImmutable();
            var batch = new List<(CampaignStart Ticket, string TaskId, BoundedCampaignState Snapshot)>();
            // Fully persist a bounded batch BEFORE any local task execution. If preparation
            // fails halfway, unresolved reservations remain visible; no implicit refund.
            foreach (var p in pending.Take(plan.Parameters.WorkerCount))
            {
                state = store.Read();
                var token = "attempt-" + Guid.NewGuid().ToString("N");
                var admitted = store.Apply(Command(state, "reserve") with { Token = token, Partition = p });
                var ticket = admitted.NewReservation ?? throw new InvalidOperationException("No new dispatch authority.");
                var taskId = "local-task/" + token;
                store.Apply(Command(admitted.State, "attach") with { Token = token, Fence = ticket.Fence, TaskId = taskId });
                batch.Add((ticket, taskId, store.Read().Campaign));
            }
            using var batchStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            var progress = new ConcurrentDictionary<string, AdaptiveWorkerObservation>();
            var running = Task.WhenAll(batch.Select(item => Task.Run(async () =>
            {
                BoundedPartitionResult? result = null; var failed = false;
                try
                {
                    result = await execute(item.Snapshot, item.Ticket, (sample, token) =>
                    {
                        token.ThrowIfCancellationRequested();
                        if (millisecondClock is null) return ValueTask.CompletedTask;
                        if (sample.Token != item.Ticket.Token || sample.Fence != item.Ticket.Fence || sample.PlanHash != item.Ticket.PlanHash)
                            throw new InvalidDataException("Progress does not belong to the executing task.");
                        progress[item.Ticket.Token] = new(item.TaskId, millisecondClock(), sample);
                        return ValueTask.CompletedTask;
                    }, batchStop.Token).ConfigureAwait(false);
                    if (result.PlanHash != item.Ticket.PlanHash || result.Token != item.Ticket.Token || result.Fence != item.Ticket.Fence ||
                        result.Partition != item.Ticket.Partition || result.LogicalPartitions != plan.LogicalPartitions)
                        throw new InvalidDataException("Scientific result identity mismatch.");
                    verifyResult(result);
                }
                catch (Exception) { failed = true; result = null; } // Failure is persisted after actual task completion below.
                return (item.Ticket, item.TaskId, Result: result, Failed: failed);
            }, CancellationToken.None)));
            Exception? observationFailure = null;
            if (millisecondClock is not null)
            {
                try
                {
                    while (!running.IsCompleted)
                    {
                        await Task.WhenAny(running, Task.Delay(state.Telemetry!.Policy.MinimumWindowMilliseconds, batchStop.Token)).ConfigureAwait(false);
                        cancellationToken.ThrowIfCancellationRequested();
                        state = store.Read();
                        var snapshots = progress.Values.OrderBy(p => p.Progress.Token, StringComparer.Ordinal).ToImmutableArray();
                        var milliseconds = millisecondClock();
                        if (state.Cancelled || state.Campaign.Boundary.Stopped || milliseconds / 1000 >= plan.DeadlineUnixSeconds)
                        {
                            if (!state.Cancelled && milliseconds / 1000 >= plan.DeadlineUnixSeconds)
                                store.Apply(Command(state, "cancel") with { NowUnixSeconds = milliseconds / 1000, Reason = "local-deadline" });
                            batchStop.Cancel(); break;
                        }
                        // A pending epoch drains existing tasks without new decisions/admissions.
                        if (!state.Campaign.Boundary.MayAdmitWork || milliseconds - state.Telemetry!.LastRoundUnixMilliseconds < state.Telemetry.Policy.MinimumWindowMilliseconds)
                            continue;
                        var round = new AdaptiveTelemetryRound("14B.telemetry-round.1", milliseconds, estimateCost!(state),
                            snapshots);
                        state = store.Apply(Command(state, "observe") with { NowUnixSeconds = milliseconds / 1000,
                            Observation = round, ExecutionProfileHash = plan.Parameters.ExecutionProfileHash }).State;
                        if (state.Campaign.Boundary.Stopped) batchStop.Cancel();
                    }
                }
                catch (Exception e) { observationFailure = e; batchStop.Cancel(); }
            }
            // Even an observer failure cannot release capacity before the actual tasks stop.
            var results = await running.ConfigureAwait(false);
            foreach (var item in results)
            {
                // Include measured metrics and a canonical decimal discrete log, not BigInteger's JSON internals.
                var receipt = ControllerIdentity.Hash(JsonSerializer.Serialize(new { item.Ticket,
                    Status = item.Failed ? "failed-local-task" : "verified-local-result", item.Result?.Search.Metrics,
                    item.Result?.Search.LogicalSignature, DiscreteLog = item.Result?.Search.DiscreteLog?.ToString(System.Globalization.CultureInfo.InvariantCulture) }));
                state = store.Read();
                state = store.Apply(Command(state, "result") with { Token = item.Ticket.Token, Fence = item.Ticket.Fence,
                    Succeeded = !item.Failed, ArtifactHash = receipt }).State;
                store.Apply(Command(state, "stopped") with { Token = item.Ticket.Token, Fence = item.Ticket.Fence,
                    TaskId = item.TaskId, ExitCode = item.Failed ? 1 : 0 });
                completed.Add(new(item.Ticket, item.Result, item.Failed, receipt));
            }
            // A cancellation cannot escape before local tasks have terminated and their evidence is retained.
            cancellationToken.ThrowIfCancellationRequested();
            if (observationFailure is not null) ExceptionDispatchInfo.Capture(observationFailure).Throw();
            // Failed work can be replaced only via the next bounded Reserve, never as an uncounted retry.
        }
    }
}
