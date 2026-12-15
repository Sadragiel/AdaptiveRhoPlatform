using System.Collections.Immutable;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AdaptiveRho.Parallel;

public enum PartitionOutcome { Unknown, Succeeded, Failed }

public sealed record CampaignStart(string Token, string PlanHash, string EpochId, int Partition,
    int Fence, long ReservedMicroUsd, PartitionOutcome Outcome = PartitionOutcome.Unknown,
    bool TaskStopped = false);

public sealed record CampaignEpochClosure(string EpochId, bool Completed, string Reason);

/// <summary>
/// Local admission model, not permission to launch. Reservations are cumulative upper bounds,
/// not billed costs. A ticket is charged before dispatch, even if the dispatch response is lost.
/// </summary>
public sealed record BoundedCampaignState(string SchemaVersion, EpochBoundaryState Boundary,
    long MaximumReservedMicroUsd, long PerStartReserveMicroUsd,
    ImmutableArray<CampaignStart> Starts, ImmutableArray<CampaignEpochClosure> Closures)
{
    [JsonIgnore] public long ReservedMicroUsd => Starts.Sum(s => s.ReservedMicroUsd);
    [JsonIgnore] public int ActiveReservations => Starts.Count(s => !s.TaskStopped);

    public static BoundedCampaignState Create(BoundedEpochPlan plan, long maximumReservedMicroUsd,
        long perStartReserveMicroUsd) => new BoundedCampaignState(plan.SchemaVersion == "14B.epoch-plan.1"
            ? "14B.local-campaign.1" : "14B.local-campaign.2", new(plan),
            maximumReservedMicroUsd, perStartReserveMicroUsd, [], []).Validate();

    public BoundedCampaignState Validate()
    {
        if (Boundary is null) throw new InvalidDataException("Missing epoch boundary.");
        Boundary.Plan.Validate();
        if (SchemaVersion != (Boundary.Plan.SchemaVersion == "14B.epoch-plan.1" ? "14B.local-campaign.1" : "14B.local-campaign.2") ||
            Starts.IsDefault || Closures.IsDefault ||
            MaximumReservedMicroUsd <= 0 || PerStartReserveMicroUsd <= 0 ||
            PerStartReserveMicroUsd > MaximumReservedMicroUsd ||
            Starts.Length > Boundary.Plan.MaximumTotalStarts ||
            Starts.Any(s => s is null || !ValidId(s.Token) || !ValidId(s.EpochId) ||
                !Regex.IsMatch(s.PlanHash ?? "", "^sha256:[a-f0-9]{64}$") ||
                s.Partition < 0 || s.Partition >= Boundary.Plan.LogicalPartitions || s.Fence < 1 ||
                s.ReservedMicroUsd != PerStartReserveMicroUsd || !Enum.IsDefined(s.Outcome)) ||
            Starts.Select(s => s.Token).Distinct().Count() != Starts.Length ||
            ActiveReservations > Boundary.Plan.MaximumConcurrentWorkers ||
            ActiveReservations > Boundary.Plan.Parameters.WorkerCount ||
            Starts.GroupBy(s => (s.EpochId, s.Partition)).Any(g =>
                !g.Select(s => s.Fence).Order().SequenceEqual(Enumerable.Range(1, g.Count())) ||
                g.Count(s => !s.TaskStopped || s.Outcome == PartitionOutcome.Unknown) > 1 ||
                g.Where(s => s.Fence < g.Max(t => t.Fence)).Any(s => !s.TaskStopped || s.Outcome != PartitionOutcome.Failed)) ||
            Closures.Any(c => c is null || !ValidId(c.EpochId) || string.IsNullOrWhiteSpace(c.Reason)) ||
            Closures.Select(c => c.EpochId).Distinct().Count() != Closures.Length)
            throw new InvalidDataException("Invalid local campaign state.");
        // Overflow is a rejection, never a wrapped allowance.
        if (ReservedMicroUsd > MaximumReservedMicroUsd)
            throw new InvalidDataException("Campaign reserve exceeded.");
        foreach (var group in Starts.GroupBy(s => s.EpochId))
        {
            if (group.Select(s => s.PlanHash).Distinct().Count() != 1 ||
                (group.Key == Boundary.Plan.Parameters.EpochId && group.First().PlanHash != Boundary.Plan.PlanHash) ||
                (group.Key != Boundary.Plan.Parameters.EpochId && !Closures.Any(c => c.EpochId == group.Key)))
                throw new InvalidDataException("Tickets must retain their epoch identity and closure history.");
        }
        foreach (var closure in Closures)
        {
            var work = Starts.Where(s => s.EpochId == closure.EpochId).ToArray();
            if (work.Any(s => !s.TaskStopped || s.Outcome == PartitionOutcome.Unknown) ||
                (closure.Completed && Enumerable.Range(0, Boundary.Plan.LogicalPartitions).Any(p =>
                    !work.Any(s => s.Partition == p && s.Outcome == PartitionOutcome.Succeeded))))
                throw new InvalidDataException("Closure contradicts terminal work evidence.");
        }
        if (Boundary.Pending is { } pending)
        {
            pending.Target.Validate();
            if (pending.SchemaVersion != "14B.epoch-transition.1" || pending.SourcePlanHash != Boundary.Plan.PlanHash ||
                pending.Sequence != Boundary.LastSequence || pending.DecisionHash != Boundary.LastDecisionHash ||
                pending.StopRequested || Boundary.Stopped || pending.Target.Parameters.EpochId == Boundary.Plan.Parameters.EpochId ||
                Closures.Any(c => c.EpochId == pending.Target.Parameters.EpochId) ||
                (pending.Target with { Parameters = Boundary.Plan.Parameters }) != Boundary.Plan)
                throw new InvalidDataException("Pending transition changed identity or campaign bounds.");
        }
        return this;
    }

    private static bool ValidId(string value) => value is not null && Regex.IsMatch(value, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");

    public BoundedCampaignState Reserve(string token, string expectedPlanHash, int partition, long nowUnixSeconds)
    {
        Validate();
        var existing = Starts.FirstOrDefault(s => s.Token == token);
        if (existing is not null)
        {
            if (existing.PlanHash != expectedPlanHash || existing.Partition != partition)
                throw new InvalidDataException("Reservation token reused for different work.");
            return this; // Reconcile a lost response, even after deadline/transition. Never dispatch twice.
        }
        var plan = Boundary.Plan;
        if (!ValidId(token) || expectedPlanHash != plan.PlanHash || partition < 0 || partition >= plan.LogicalPartitions)
            throw new InvalidDataException("Invalid reservation identity.");
        if (!Boundary.MayAdmitWork || Closures.Any(c => c.EpochId == plan.Parameters.EpochId) ||
            nowUnixSeconds < 0 || nowUnixSeconds >= plan.DeadlineUnixSeconds ||
            Starts.Length >= plan.MaximumTotalStarts || ActiveReservations >= plan.Parameters.WorkerCount ||
            ReservedMicroUsd > MaximumReservedMicroUsd - PerStartReserveMicroUsd)
            throw new InvalidOperationException("Campaign admission closed or limit exhausted.");
        var prior = Starts.Where(s => s.EpochId == plan.Parameters.EpochId && s.Partition == partition).ToArray();
        if (prior.Any(s => !s.TaskStopped || s.Outcome != PartitionOutcome.Failed))
            throw new InvalidOperationException("Partition already completed, active or unresolved.");
        return (this with { Starts = Starts.Add(new(token, plan.PlanHash, plan.Parameters.EpochId,
            partition, prior.Length + 1, PerStartReserveMicroUsd)) }).Validate();
    }

    public BoundedCampaignState RecordOutcome(string token, int fence, PartitionOutcome outcome)
    {
        if (outcome is not (PartitionOutcome.Succeeded or PartitionOutcome.Failed))
            throw new InvalidDataException("An explicit validated outcome is required.");
        return Update(token, fence, start =>
        {
            if (start.Outcome != PartitionOutcome.Unknown && start.Outcome != outcome)
                throw new InvalidDataException("Conflicting terminal outcome.");
            return start with { Outcome = outcome };
        });
    }

    // This is an observation of actual task termination, NOT a stop request or lease expiry.
    public BoundedCampaignState ObserveTaskStopped(string token, int fence) =>
        Update(token, fence, start => start with { TaskStopped = true });

    private BoundedCampaignState Update(string token, int fence, Func<CampaignStart, CampaignStart> apply)
    {
        Validate();
        var index = -1;
        for (var i = 0; i < Starts.Length; i++) if (Starts[i].Token == token) { index = i; break; }
        if (index < 0 || Starts[index].Fence != fence) throw new InvalidDataException("Unknown or mismatched ticket fence.");
        var start = Starts[index]; var next = apply(start);
        if (next == start) return this;
        if (Closures.Any(c => c.EpochId == start.EpochId) ||
            Starts.Any(s => s.EpochId == start.EpochId && s.Partition == start.Partition && s.Fence > fence))
            throw new InvalidDataException("Closed epoch or superseded attempt cannot change.");
        return (this with { Starts = Starts.SetItem(index, next) }).Validate();
    }

    public BoundedCampaignState Receive(ControllerDecision decision) =>
        (this with { Boundary = Boundary.Receive(decision) }).Validate();

    public BoundedCampaignState CloseCurrentEpoch(bool completed, string reason)
    {
        Validate();
        var epoch = Boundary.Plan.Parameters.EpochId;
        var closure = new CampaignEpochClosure(epoch, completed, reason);
        var existing = Closures.FirstOrDefault(c => c.EpochId == epoch);
        if (existing is not null)
            return existing == closure ? this : throw new InvalidDataException("Conflicting epoch closure.");
        var work = Starts.Where(s => s.EpochId == epoch).ToArray();
        if (string.IsNullOrWhiteSpace(reason) || ActiveReservations != 0 ||
            work.Any(s => s.Outcome == PartitionOutcome.Unknown) ||
            (completed && Enumerable.Range(0, Boundary.Plan.LogicalPartitions).Any(p =>
                !work.Any(s => s.Partition == p && s.Outcome == PartitionOutcome.Succeeded))))
            throw new InvalidOperationException("Epoch lacks terminal evidence for the requested closure.");
        // An explicit aborted closure is kept separate from a scientifically completed epoch.
        return (this with { Closures = Closures.Add(closure) }).Validate();
    }

    public BoundedCampaignState ActivatePendingEpoch(long nowUnixSeconds)
    {
        Validate();
        var target = Boundary.Pending?.Target ?? throw new InvalidOperationException("No pending epoch.");
        var closed = Closures.Any(c => c.EpochId == Boundary.Plan.Parameters.EpochId);
        // Do not enter an epoch that cannot even admit its initial logical work set.
        if (Boundary.Plan.MaximumTotalStarts - Starts.Length < target.LogicalPartitions ||
            (MaximumReservedMicroUsd - ReservedMicroUsd) / PerStartReserveMicroUsd < target.LogicalPartitions)
            throw new InvalidOperationException("Remaining campaign envelope cannot fund the next epoch.");
        return (this with { Boundary = Boundary.ActivateAfterClosure(closed,
            ActiveReservations, ActiveReservations, nowUnixSeconds) }).Validate();
    }
}
