using System.Collections.Immutable;
using System.Text.Json.Serialization;

namespace AdaptiveRho.Parallel;

public sealed record AdaptiveTelemetryPolicy(int MinimumWindowMilliseconds = 1000,
    int MaximumAgeMilliseconds = 10000, int AlignmentToleranceMilliseconds = 2000)
{
    public AdaptiveTelemetryPolicy Validate()
    {
        if (MinimumWindowMilliseconds is < 100 or > 60000 ||
            MaximumAgeMilliseconds < MinimumWindowMilliseconds || MaximumAgeMilliseconds > 60000 ||
            AlignmentToleranceMilliseconds is < 0 or > 5000)
            throw new InvalidDataException("Invalid frozen telemetry policy.");
        return this;
    }
}

/// <summary>Host-authenticated worker envelope; timestamps alone are NOT authentication.</summary>
public sealed record AdaptiveWorkerObservation([property: JsonRequired] string TaskId,
    [property: JsonRequired] long GeneratedAtUnixMilliseconds, [property: JsonRequired] BoundedPartitionProgress Progress);
public sealed record AdaptiveTelemetryRound([property: JsonRequired] string SchemaVersion,
    [property: JsonRequired] long ObservedAtUnixMilliseconds, [property: JsonRequired] decimal EstimatedCostUsd,
    [property: JsonRequired] ImmutableArray<AdaptiveWorkerObservation> Reports,
    string? ProposedConfigurationHash = null);
public sealed record AdaptiveTelemetryAggregation(AdaptiveTelemetryState State, ControllerMetricSample Sample,
    bool ResetHistory, string Status);

/// <summary>Stored inside the session CAS. Cumulative counters are never summed as windows.</summary>
public sealed record AdaptiveTelemetryState(AdaptiveTelemetryPolicy Policy, long LastRoundUnixMilliseconds,
    ImmutableArray<AdaptiveWorkerObservation> LastSeen, ImmutableArray<AdaptiveWorkerObservation> Baseline,
    long BaselineUnixMilliseconds)
{
    public static AdaptiveTelemetryState Create(AdaptiveTelemetryPolicy policy) => new(policy.Validate(), 0, [], [], 0);

    public void Validate(AdaptiveCampaignSession session)
    {
        Policy.Validate();
        if (LastRoundUnixMilliseconds < 0 || LastRoundUnixMilliseconds > EpochWorkPlanJson.MaximumSafeInteger ||
            LastRoundUnixMilliseconds / 1000 > session.LastObservedUnixSeconds ||
            LastSeen.IsDefault || Baseline.IsDefault || LastSeen.Length > 16 || Baseline.Length > 2 ||
            BaselineUnixMilliseconds < 0 || BaselineUnixMilliseconds > LastRoundUnixMilliseconds ||
            (Baseline.Length == 0) != (BaselineUnixMilliseconds == 0) ||
            LastSeen.Select(x => x.Progress.Token).Distinct().Count() != LastSeen.Length ||
            Baseline.Select(x => x.Progress.Token).Distinct().Count() != Baseline.Length)
            throw new InvalidDataException("Invalid persisted telemetry state.");
        foreach (var report in LastSeen)
        {
            ValidateReport(report, session, false);
            if (report.GeneratedAtUnixMilliseconds > LastRoundUnixMilliseconds)
                throw new InvalidDataException("Telemetry high-water mark is in the future.");
        }
        foreach (var report in Baseline)
        {
            ValidateReport(report, session, false);
            if (report.GeneratedAtUnixMilliseconds > BaselineUnixMilliseconds ||
                !LastSeen.Any(x => x == report || (x.Progress.Token == report.Progress.Token &&
                    x.Progress.Telemetry.Sequence >= report.Progress.Telemetry.Sequence)))
                throw new InvalidDataException("Invalid telemetry baseline.");
            var latest = LastSeen.Single(x => x.Progress.Token == report.Progress.Token);
            if (latest != report) ValidateAdvance(report, latest);
        }
    }

    public AdaptiveTelemetryAggregation Observe(AdaptiveCampaignSession session, AdaptiveTelemetryRound round)
    {
        var now = round.ObservedAtUnixMilliseconds;
        var plan = session.Campaign.Boundary.Plan;
        if (round.SchemaVersion != "14B.telemetry-round.1" || now <= LastRoundUnixMilliseconds ||
            now > EpochWorkPlanJson.MaximumSafeInteger || now < 0 ||
            (LastRoundUnixMilliseconds != 0 && now - LastRoundUnixMilliseconds < Policy.MinimumWindowMilliseconds) ||
            round.Reports.IsDefault || round.Reports.Length > 2 ||
            round.Reports.Select(x => x.Progress.Token).Distinct().Count() != round.Reports.Length)
            throw new InvalidDataException("Invalid or over-frequent observation round.");
        var seen = LastSeen.ToDictionary(x => x.Progress.Token);
        var fresh = new List<AdaptiveWorkerObservation>();
        foreach (var report in round.Reports)
        {
            ValidateReport(report, session, true);
            if (report.GeneratedAtUnixMilliseconds > now)
                throw new InvalidDataException("Future worker telemetry.");
            var isNew = true;
            if (seen.TryGetValue(report.Progress.Token, out var previous))
            {
                if (report.Progress.Telemetry.Sequence == previous.Progress.Telemetry.Sequence)
                {
                    if (report != previous) throw new InvalidDataException("Conflicting telemetry replay.");
                    isNew = false;
                }
                else ValidateAdvance(previous, report);
            }
            seen[report.Progress.Token] = report;
            if (isNew && now - report.GeneratedAtUnixMilliseconds <= Policy.MaximumAgeMilliseconds)
                fresh.Add(report);
        }
        var active = session.Campaign.Starts.Where(t => !t.TaskStopped).OrderBy(t => t.Token, StringComparer.Ordinal).ToArray();
        var current = fresh.OrderBy(x => x.Progress.Token, StringComparer.Ordinal).ToImmutableArray();
        var complete = active.Length > 0 && active.All(t => t.Outcome == PartitionOutcome.Unknown &&
            current.Any(r => r.Progress.Token == t.Token && !r.Progress.Telemetry.Final));
        var missing = active.Count(t => t.Outcome == PartitionOutcome.Unknown && seen.ContainsKey(t.Token) && session.Tasks.Any(b => b.Token == t.Token) &&
            !current.Any(r => r.Progress.Token == t.Token) && seen.GetValueOrDefault(t.Token)?.Progress.Telemetry.Final != true);
        // A terminal/final sample or a task with no first progress yet is not a
        // missing RUNNING worker. The independent task-start deadline covers it.
        var state = this with { LastRoundUnixMilliseconds = now,
            LastSeen = seen.Values.OrderBy(x => x.Progress.Token, StringComparer.Ordinal).ToImmutableArray() };
        var seconds = LastRoundUnixMilliseconds == 0 ? Policy.MinimumWindowMilliseconds / 1000d : (now - LastRoundUnixMilliseconds) / 1000d;
        ControllerMetricSample Health() => new(session.LastMetricSequence + 1, plan.Parameters.EpochId,
            plan.Parameters.ConfigurationHash, 0, seconds, 0, 0, 1, 0, 0, 0, 0, 0, 0,
            active.Length, missing, round.EstimatedCostUsd, session.Campaign.MaximumReservedMicroUsd / 1_000_000m,
            ObservationComplete: false);
        if (!complete)
            return new(state with { Baseline = [], BaselineUnixMilliseconds = 0 }, Health(), Baseline.Length > 0,
                missing > 0 ? "missing-or-stale" : "idle-or-draining");
        var sameCohort = Baseline.Select(x => x.Progress.Token).SequenceEqual(current.Select(x => x.Progress.Token));
        if (!sameCohort)
            return new(state with { Baseline = current, BaselineUnixMilliseconds = now }, Health(), true, "baseline");
        seconds = (now - BaselineUnixMilliseconds) / 1000d;
        var pairs = Baseline.Zip(current).ToArray();
        if (pairs.Any(p => Math.Abs((p.Second.Progress.Telemetry.ElapsedSeconds - p.First.Progress.Telemetry.ElapsedSeconds) - seconds)
            > Policy.AlignmentToleranceMilliseconds / 1000d))
            return new(state with { Baseline = current, BaselineUnixMilliseconds = now }, Health(), true, "unaligned");
        long steps = 0, submissions = 0, memory = 0;
        int points = 0, depth = 0, capacity = 0, restarts = 0, failures = 0, informative = 0, uninformative = 0;
        double latency = 0;
        checked
        {
            foreach (var (previous, latest) in pairs)
            {
                var a = previous.Progress.Telemetry; var b = latest.Progress.Telemetry;
                steps += b.Steps - a.Steps; points += b.SubmittedPoints - a.SubmittedPoints;
                submissions += b.StoreSubmissions - a.StoreSubmissions; latency += b.StoreLatencyMilliseconds - a.StoreLatencyMilliseconds;
                depth += b.QueueDepth; capacity += b.QueueCapacity; memory += b.MemoryBytes;
                restarts += b.LeaseRetries - a.LeaseRetries; failures += b.Failures - a.Failures;
                informative += b.InformativeCollisions - a.InformativeCollisions; uninformative += b.UninformativeCollisions - a.UninformativeCollisions;
            }
        }
        var sample = new ControllerMetricSample(session.LastMetricSequence + 1, plan.Parameters.EpochId,
            plan.Parameters.ConfigurationHash, steps, seconds, points, depth, capacity, submissions == 0 ? 0 : latency / submissions,
            restarts, informative, uninformative, memory, failures, active.Length, 0, round.EstimatedCostUsd,
            session.Campaign.MaximumReservedMicroUsd / 1_000_000m, round.ProposedConfigurationHash, true).Validate();
        return new(state with { Baseline = current, BaselineUnixMilliseconds = now }, sample, false, "measured");
    }

    private static void ValidateReport(AdaptiveWorkerObservation report, AdaptiveCampaignSession session, bool active)
    {
        var p = report.Progress; var t = p.Telemetry;
        var ticket = session.Campaign.Starts.SingleOrDefault(s => s.Token == p.Token && s.Fence == p.Fence);
        // Historical high-water marks are retained after activation, but can never be re-ingested.
        if (ticket is null || ticket.PlanHash != p.PlanHash || ticket.Partition != p.Partition ||
            (active && (ticket.TaskStopped || p.PlanHash != session.Campaign.Boundary.Plan.PlanHash)) ||
            !session.Tasks.Any(b => b.Token == p.Token && b.Fence == p.Fence && b.TaskId == report.TaskId) ||
            p.LogicalPartitions != session.Campaign.Boundary.Plan.LogicalPartitions ||
            (active && (t.ExperimentId != session.Campaign.Boundary.Plan.Parameters.ExperimentId ||
                t.ConfigurationHash != session.Campaign.Boundary.Plan.Parameters.ConfigurationHash)) ||
            report.GeneratedAtUnixMilliseconds < 1 || report.GeneratedAtUnixMilliseconds > EpochWorkPlanJson.MaximumSafeInteger ||
            t.Sequence is < 0 or > 127 || !double.IsFinite(t.ElapsedSeconds) || t.ElapsedSeconds <= 0 ||
            t.Steps < 0 || t.Steps > EpochWorkPlanJson.MaximumSafeInteger || t.SubmittedPoints < 0 ||
            t.QueueCapacity < 1 || t.QueueDepth < 0 || t.QueueDepth > t.QueueCapacity || t.LeaseRetries < 0 || t.Failures < 0 ||
            t.InformativeCollisions < 0 || t.UninformativeCollisions < 0 || t.MemoryBytes < 0 || t.MemoryBytes > EpochWorkPlanJson.MaximumSafeInteger ||
            t.StoreSubmissions < 0 || t.StoreSubmissions > EpochWorkPlanJson.MaximumSafeInteger ||
            !double.IsFinite(t.StoreLatencyMilliseconds) || t.StoreLatencyMilliseconds < 0)
            throw new InvalidDataException("Unbound or invalid worker telemetry.");
    }

    private static void ValidateAdvance(AdaptiveWorkerObservation previous, AdaptiveWorkerObservation latest)
    {
        var a = previous.Progress.Telemetry; var b = latest.Progress.Telemetry;
        if (a.Final || b.Sequence <= a.Sequence || b.ElapsedSeconds <= a.ElapsedSeconds ||
            latest.GeneratedAtUnixMilliseconds < previous.GeneratedAtUnixMilliseconds || b.Steps < a.Steps ||
            b.SubmittedPoints < a.SubmittedPoints || b.LeaseRetries < a.LeaseRetries || b.Failures < a.Failures ||
            b.InformativeCollisions < a.InformativeCollisions || b.UninformativeCollisions < a.UninformativeCollisions ||
            b.StoreSubmissions < a.StoreSubmissions || b.StoreLatencyMilliseconds < a.StoreLatencyMilliseconds)
            throw new InvalidDataException("Worker telemetry counters/time regressed or followed a final sample.");
    }
}
