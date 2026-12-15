using System.Collections.Immutable;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AdaptiveRho.Parallel;

public sealed record AdaptiveRequestReceipt(string RequestId, string RequestHash);
public sealed record AdaptiveTaskBinding(string Token, int Fence, string TaskId);
public sealed record AdaptiveResultReceipt(string Token, int Fence, string PlanHash,
    PartitionOutcome Outcome, string ArtifactHash);

/// <summary>Trusted host input, NOT a public API or task-launch authorization.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AdaptiveSessionCommand(string RequestId, long ExpectedRevision, string Operation,
    string ExpectedPlanHash, long NowUnixSeconds, string? Token = null, int? Fence = null,
    int? Partition = null, string? TaskId = null, int? ExitCode = null,
    bool? Succeeded = null, string? ArtifactHash = null, string? Reason = null,
    ControllerMetricSample? Sample = null, string? ExecutionProfileHash = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AdaptiveTelemetryRound? Observation = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? StopCode = null);

public sealed record AdaptiveSessionTransition(AdaptiveCampaignSession State, bool Replayed,
    ControllerDecision? Decision = null, CampaignStart? NewReservation = null);

/// <summary>
/// Single atomic state: resource policy + accounting + fenced work + replay history.
/// Persistence, actual task observations, metric provenance and mathematical result
/// verification belong to the trusted host. No AWS SDK or I/O in this reducer.
/// </summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AdaptiveCampaignSession(string SchemaVersion, long Revision,
    BoundedCampaignState Campaign, ControllerBounds Bounds, HeuristicControllerMemory Memory,
    ImmutableArray<ControllerMetricSample> Window, long LastMetricSequence, decimal LastEstimatedCostUsd,
    ImmutableArray<AdaptiveRequestReceipt> Requests, ImmutableArray<AdaptiveTaskBinding> Tasks,
    ImmutableArray<AdaptiveResultReceipt> Results, bool Cancelled, long LastObservedUnixSeconds,
    ImmutableArray<string> ValidatedConfigurationHashes,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AdaptiveTelemetryState? Telemetry = null)
{
    public const int MaximumEvents = 256;
    public const int MaximumEpochs = 4;
    private static bool Id(string? s) => s is not null && Regex.IsMatch(s, "\\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\z");
    private static bool Hash(string? s) => s is not null && Regex.IsMatch(s, "\\Asha256:[a-f0-9]{64}\\z");
    private static bool TaskId(string? s) => s is not null && Regex.IsMatch(s, "\\A[A-Za-z0-9][A-Za-z0-9:./_-]{0,255}\\z");

    public static AdaptiveCampaignSession Create(BoundedEpochPlan plan, ControllerBounds bounds,
        long maximumReservedMicroUsd, long perStartReserveMicroUsd,
        IEnumerable<string>? validatedConfigurationHashes = null, AdaptiveTelemetryPolicy? telemetryPolicy = null)
    {
        plan.Validate(); bounds.Validate();
        if (plan.SchemaVersion != "14B.epoch-plan.2" || plan.Parameters.ExperimentId.Length > 32)
            throw new InvalidDataException("Adaptive session requires a fresh v2 plan with a short experiment ID.");
        return new AdaptiveCampaignSession(telemetryPolicy is null ? "14B.adaptive-session.1" : "14B.adaptive-session.2", 0,
            BoundedCampaignState.Create(plan, maximumReservedMicroUsd, perStartReserveMicroUsd), bounds,
            new HeuristicAdaptiveController(bounds).CaptureMemory(), [], -1, 0, [], [], [], false, 0,
            (validatedConfigurationHashes ?? [plan.Parameters.ConfigurationHash]).ToImmutableArray(),
            telemetryPolicy is null ? null : AdaptiveTelemetryState.Create(telemetryPolicy)).Validate();
    }

    public AdaptiveCampaignSession Validate()
    {
        Campaign.Validate(); Bounds.Validate();
        var plan = Campaign.Boundary.Plan;
        _ = EpochWorkPlanJson.Serialize(plan);
        if (SchemaVersion is not ("14B.adaptive-session.1" or "14B.adaptive-session.2") ||
            (SchemaVersion == "14B.adaptive-session.2") != (Telemetry is not null) || plan.SchemaVersion != "14B.epoch-plan.2" ||
            Campaign.MaximumReservedMicroUsd > 1_000_000 ||
            Revision < 0 || Requests.IsDefault || Tasks.IsDefault || Results.IsDefault || Window.IsDefault ||
            ValidatedConfigurationHashes.IsDefaultOrEmpty || ValidatedConfigurationHashes.Length > 16 ||
            ValidatedConfigurationHashes.Any(h => !Hash(h)) ||
            ValidatedConfigurationHashes.Distinct().Count() != ValidatedConfigurationHashes.Length ||
            !ValidatedConfigurationHashes.Contains(plan.Parameters.ConfigurationHash) ||
            Revision != Requests.Length || Requests.Length > MaximumEvents || LastMetricSequence < -1 ||
            LastObservedUnixSeconds < 0 || LastEstimatedCostUsd < 0 ||
            Bounds.MaximumWorkers > plan.MaximumConcurrentWorkers || Bounds.MaximumWorkers > plan.LogicalPartitions ||
            Bounds.MovingWindow > 32 || Bounds.MinimumSamples > 32 || Bounds.HysteresisWindows > 32 ||
            Campaign.Closures.Length > MaximumEpochs || Window.Length > Math.Max(Bounds.MinimumSamples, Bounds.MovingWindow) ||
            Requests.Any(r => r is null || !Id(r.RequestId) || !Hash(r.RequestHash)) ||
            Requests.Select(r => r.RequestId).Distinct().Count() != Requests.Length ||
            Tasks.Any(t => t is null || !TaskId(t.TaskId) || !Campaign.Starts.Any(s => s.Token == t.Token && s.Fence == t.Fence)) ||
            Tasks.Select(t => t.Token).Distinct().Count() != Tasks.Length ||
            Tasks.Select(t => t.TaskId).Distinct().Count() != Tasks.Length ||
            Results.Any(r => r is null || !Hash(r.ArtifactHash) || r.Outcome == PartitionOutcome.Unknown ||
                !Campaign.Starts.Any(s => s.Token == r.Token && s.Fence == r.Fence && s.PlanHash == r.PlanHash && s.Outcome == r.Outcome)) ||
            Results.Select(r => r.Token).Distinct().Count() != Results.Length ||
            Campaign.Starts.Any(s => (s.TaskStopped && !Tasks.Any(t => t.Token == s.Token)) ||
                (s.Outcome != PartitionOutcome.Unknown && !Results.Any(r => r.Token == s.Token))) ||
            Window.Any(s => s.EpochId != plan.Parameters.EpochId || s.ConfigurationHash != plan.Parameters.ConfigurationHash ||
                s.Sequence > LastMetricSequence || s.EstimatedCostUsd > LastEstimatedCostUsd) ||
            Window.Zip(Window.Skip(1)).Any(p => p.First.Sequence >= p.Second.Sequence) ||
            Memory.LastChangeSequence > LastMetricSequence)
            throw new InvalidDataException("Invalid adaptive campaign session.");
        if (Bounds.ReservedOverheadPolicy is { } budgetPolicy &&
            (budgetPolicy.MaximumMicroUsd != Campaign.MaximumReservedMicroUsd ||
             (LastMetricSequence >= 0 && LastEstimatedCostUsd < budgetPolicy.FixedReservedMicroUsd / 1_000_000m)))
            throw new InvalidDataException("Session budget differs from frozen reserved-overhead policy.");
        foreach (var sample in Window)
        {
            sample.Validate();
            _ = Bounds.ReservedOverheadPolicy?.ScaleDownFraction(sample);
        }
        Telemetry?.Validate(this);
        _ = HeuristicAdaptiveController.Restore(Bounds, Memory);
        // Validate initial/current values too, without modifying persisted controller memory.
        _ = new HeuristicAdaptiveController(Bounds).Decide([
            new(0, plan.Parameters.EpochId, plan.Parameters.ConfigurationHash, 0, 1, 0, 0, 1, 0,
                0, 0, 0, 0, 0, 0, 0, Campaign.MaximumReservedMicroUsd / 1_000_000m, Campaign.MaximumReservedMicroUsd / 1_000_000m)
        ], plan.Parameters);
        return this;
    }

    public AdaptiveSessionTransition Apply(AdaptiveSessionCommand command)
    {
        Validate();
        if (!Id(command.RequestId)) throw new InvalidDataException("Invalid request ID.");
        var requestHash = ControllerIdentity.Hash(JsonSerializer.Serialize(command));
        var replay = Requests.FirstOrDefault(r => r.RequestId == command.RequestId);
        if (replay is not null)
        {
            if (replay.RequestHash != requestHash) throw new InvalidDataException("Conflicting request replay.");
            return new(this, true); // NO task effect, even after transition/cancellation/deadline.
        }
        if (command.ExpectedRevision != Revision || command.ExpectedPlanHash != Campaign.Boundary.Plan.PlanHash ||
            command.NowUnixSeconds < LastObservedUnixSeconds || Requests.Length >= MaximumEvents)
            throw new InvalidOperationException("Stale revision/plan/time or exhausted session history.");
        ValidateCommandShape(command);
        var next = this;
        ControllerDecision? decision = null;
        CampaignStart? reservation = null;
        var plan = Campaign.Boundary.Plan;
        switch (command.Operation)
        {
            case "metrics":
            case "observe":
                if (command.Operation == "observe" && Requests.Length >= MaximumEvents - 2 * Campaign.ActiveReservations - 3)
                    throw new InvalidOperationException("Observation history exhausted; preserve terminal reconciliation capacity.");
                if (Cancelled || !Campaign.Boundary.MayAdmitWork || command.NowUnixSeconds >= plan.DeadlineUnixSeconds)
                    throw new InvalidOperationException("No metrics decision after stop, pending transition or deadline.");
                if ((command.Operation == "observe") != (Telemetry is not null))
                    throw new InvalidOperationException("Use the telemetry interface frozen at session creation.");
                AdaptiveTelemetryAggregation? aggregation = null;
                if (command.Operation == "observe")
                {
                    if (command.Observation!.ObservedAtUnixMilliseconds / 1000 != command.NowUnixSeconds)
                        throw new InvalidDataException("Observation is not bound to the trusted command clock.");
                    if (command.Observation.ProposedConfigurationHash is { } candidate && !ValidatedConfigurationHashes.Contains(candidate))
                        throw new InvalidDataException("Candidate was not mathematically validated at session creation.");
                    aggregation = Telemetry!.Observe(this, command.Observation);
                }
                var sample = (aggregation?.Sample ?? command.Sample!).Validate();
                if (sample.Sequence <= LastMetricSequence || sample.Sequence > EpochWorkPlanJson.MaximumSafeInteger ||
                    sample.Steps > EpochWorkPlanJson.MaximumSafeInteger || sample.MemoryBytes > EpochWorkPlanJson.MaximumSafeInteger ||
                    (sample.ProposedConfigurationHash is { } proposed && !ValidatedConfigurationHashes.Contains(proposed)) ||
                    sample.EpochId != plan.Parameters.EpochId || sample.ConfigurationHash != plan.Parameters.ConfigurationHash ||
                    command.ExecutionProfileHash != plan.Parameters.ExecutionProfileHash ||
                    sample.ActiveWorkers != Campaign.ActiveReservations || sample.MissingWorkers > sample.ActiveWorkers ||
                    sample.EstimatedCostUsd < LastEstimatedCostUsd ||
                    sample.BudgetLimitUsd != Campaign.MaximumReservedMicroUsd / 1_000_000m)
                    throw new InvalidDataException("Stale or incorrectly scoped controller metrics.");
                var history = aggregation?.ResetHistory == true ? ImmutableArray<ControllerMetricSample>.Empty : Window;
                var window = history.Add(sample).TakeLast(Math.Max(Bounds.MinimumSamples, Bounds.MovingWindow)).ToImmutableArray();
                var controller = HeuristicAdaptiveController.Restore(Bounds, Memory);
                decision = controller.Decide(window, plan.Parameters);
                var campaign = Campaign.Receive(decision);
                next = this with { Campaign = campaign, Memory = controller.CaptureMemory(), Window = window,
                    LastMetricSequence = sample.Sequence, LastEstimatedCostUsd = sample.EstimatedCostUsd,
                    Telemetry = aggregation?.State ?? Telemetry };
                break;
            case "reserve":
                if (Cancelled) throw new InvalidOperationException("Campaign cancelled.");
                var admitted = Campaign.Reserve(command.Token!, command.ExpectedPlanHash, command.Partition!.Value, command.NowUnixSeconds);
                if (admitted.Starts.Length == Campaign.Starts.Length)
                    throw new InvalidOperationException("Existing reservation cannot grant a second dispatch; reconcile original request.");
                reservation = admitted.Starts[^1];
                next = this with { Campaign = admitted };
                break;
            case "attach":
                var attached = Ticket(command);
                if (!TaskId(command.TaskId) || attached.TaskStopped || Tasks.Any(t => t.Token == attached.Token || t.TaskId == command.TaskId))
                    throw new InvalidOperationException("Task already bound or invalid.");
                next = this with { Tasks = Tasks.Add(new(attached.Token, attached.Fence, command.TaskId!)) };
                break;
            case "result":
                var resultTicket = Ticket(command);
                if (!Hash(command.ArtifactHash) || Results.Any(r => r.Token == resultTicket.Token))
                    throw new InvalidDataException("Invalid or duplicate result; reconcile original request.");
                var outcome = command.Succeeded!.Value ? PartitionOutcome.Succeeded : PartitionOutcome.Failed;
                next = this with { Campaign = Campaign.RecordOutcome(resultTicket.Token, resultTicket.Fence, outcome),
                    Results = Results.Add(new(resultTicket.Token, resultTicket.Fence, resultTicket.PlanHash, outcome, command.ArtifactHash!)) };
                break;
            case "stopped":
                var stoppedTicket = Ticket(command);
                if (!Tasks.Any(t => t.Token == stoppedTicket.Token && t.Fence == stoppedTicket.Fence && t.TaskId == command.TaskId) ||
                    (stoppedTicket.Outcome == PartitionOutcome.Succeeded && command.ExitCode != 0))
                    throw new InvalidDataException("STOPPED evidence does not match task/result.");
                // Nonzero exit is a failure receipt from the trusted task-observer, not a successful result.
                if (command.ExitCode != 0 && stoppedTicket.Outcome == PartitionOutcome.Unknown)
                    next = this with { Campaign = Campaign.RecordOutcome(stoppedTicket.Token, stoppedTicket.Fence, PartitionOutcome.Failed),
                        Results = Results.Add(new(stoppedTicket.Token, stoppedTicket.Fence, stoppedTicket.PlanHash,
                            PartitionOutcome.Failed, requestHash)) };
                next = next with { Campaign = next.Campaign.ObserveTaskStopped(stoppedTicket.Token, stoppedTicket.Fence) };
                break;
            case "close":
                next = this with { Campaign = Campaign.CloseCurrentEpoch(command.Succeeded!.Value, command.Reason!) };
                break;
            case "activate":
                if (Cancelled || Campaign.Closures.Length >= MaximumEpochs)
                    throw new InvalidOperationException("Cancelled or epoch limit exhausted.");
                next = this with { Campaign = Campaign.ActivatePendingEpoch(command.NowUnixSeconds), Window = [],
                    Telemetry = Telemetry is null ? null : Telemetry with { Baseline = [], BaselineUnixMilliseconds = 0 } };
                break;
            case "cancel":
                next = this with { Cancelled = true };
                break;
            default: throw new InvalidDataException("Unsupported adaptive session operation.");
        }
        next = (next with { Revision = checked(Revision + 1), Requests = Requests.Add(new(command.RequestId, requestHash)),
            LastObservedUnixSeconds = command.NowUnixSeconds }).Validate();
        return new(next, false, decision, reservation);
    }

    private CampaignStart Ticket(AdaptiveSessionCommand command)
    {
        var ticket = Campaign.Starts.SingleOrDefault(t => t.Token == command.Token && t.Fence == command.Fence);
        if (ticket is null || ticket.PlanHash != Campaign.Boundary.Plan.PlanHash)
            throw new InvalidDataException("Unknown, stale or wrong-epoch ticket.");
        return ticket;
    }

    private static void ValidateCommandShape(AdaptiveSessionCommand c)
    {
        var actual = new List<string>();
        if (c.Token is not null) actual.Add("token"); if (c.Fence is not null) actual.Add("fence");
        if (c.Partition is not null) actual.Add("partition"); if (c.TaskId is not null) actual.Add("task");
        if (c.ExitCode is not null) actual.Add("exit"); if (c.Succeeded is not null) actual.Add("success");
        if (c.ArtifactHash is not null) actual.Add("artifact"); if (c.Reason is not null) actual.Add("reason");
        if (c.Sample is not null) actual.Add("sample"); if (c.ExecutionProfileHash is not null) actual.Add("profile");
        if (c.Observation is not null) actual.Add("observation");
        if (c.StopCode is not null) actual.Add("stop-code");
        string[] expected = c.Operation switch
        {
            "metrics" => ["sample", "profile"], "reserve" => ["token", "partition"],
            "observe" => ["observation", "profile"],
            "attach" => ["token", "fence", "task"], "result" => ["token", "fence", "success", "artifact"],
            "stopped" => c.StopCode is null ? ["token", "fence", "task", "exit"] : ["token", "fence", "task", "stop-code"], "close" => ["success", "reason"],
            "activate" => [], "cancel" => ["reason"], _ => throw new InvalidDataException("Unknown operation.")
        };
        if (!actual.Order().SequenceEqual(expected.Order()) || (c.Reason is not null && !Id(c.Reason)) ||
            (c.Token is not null && !Id(c.Token)) || c.Fence is < 1 || c.ExitCode is < 0 or > 255 ||
            (c.StopCode is not null && c.StopCode != "TaskFailedToStart"))
            throw new InvalidDataException("Unexpected command fields or values.");
    }
}
