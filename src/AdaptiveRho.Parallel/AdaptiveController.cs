using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AdaptiveRho.Parallel;

public enum ControllerMode { Disabled, Static, HeuristicAdaptive }

public sealed record ControllerMetricSample(
    long Sequence, string EpochId, string ConfigurationHash, long Steps, double WindowSeconds,
    int DistinguishedPoints, int QueueDepth, int QueueCapacity, double StoreLatencyMilliseconds,
    int Restarts, int InformativeCollisions, int UninformativeCollisions, long MemoryBytes,
    int Failures, int ActiveWorkers, int MissingWorkers, decimal EstimatedCostUsd,
    decimal BudgetLimitUsd, string? ProposedConfigurationHash = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? ObservationComplete = null)
{
    public double StepsPerSecond => WindowSeconds > 0 ? Steps / WindowSeconds : 0;
    public double DistinguishedDensity => Steps > 0 ? (double)DistinguishedPoints / Steps : 0;
    public double DistinguishedPerSecond => WindowSeconds > 0 ? DistinguishedPoints / WindowSeconds : 0;
    public double QueueUtilization => QueueCapacity > 0 ? (double)QueueDepth / QueueCapacity : 0;
    public double RestartRate => WindowSeconds > 0 ? Restarts / WindowSeconds : 0;

    public ControllerMetricSample Validate()
    {
        if (Sequence < 0 || string.IsNullOrWhiteSpace(EpochId) ||
            !Regex.IsMatch(ConfigurationHash ?? "", "\\Asha256:[a-f0-9]{64}\\z") ||
            Steps < 0 || !double.IsFinite(WindowSeconds) || WindowSeconds <= 0 || DistinguishedPoints < 0 || QueueDepth < 0 ||
            QueueCapacity < 1 || QueueDepth > QueueCapacity || !double.IsFinite(StoreLatencyMilliseconds) || StoreLatencyMilliseconds < 0 || Restarts < 0 ||
            InformativeCollisions < 0 || UninformativeCollisions < 0 || MemoryBytes < 0 || Failures < 0 ||
            ActiveWorkers < 0 || MissingWorkers < 0 || EstimatedCostUsd < 0 || BudgetLimitUsd <= 0)
            throw new ArgumentOutOfRangeException(nameof(ControllerMetricSample), "Metric sample is incomplete or outside its physical bounds.");
        if (ProposedConfigurationHash is { } proposed &&
            !Regex.IsMatch(proposed, "\\Asha256:[a-f0-9]{64}\\z"))
            throw new ArgumentException("Proposed configuration hash is invalid.", nameof(ProposedConfigurationHash));
        return this;
    }
}

public sealed record ControllerParameters(
    int DistinguishedBits, int BatchSize, int WorkerCount, int TaskAllocation,
    int RestartLimit, string ConfigurationHash, string EpochId, string ExperimentId)
{
    public string ExecutionProfileHash => ControllerIdentity.ExecutionProfileHash(this);
}

/// <summary>Frozen cost-evidence binding, never supplied by a worker/metric event.
/// Full estimates and admission reservations remain unchanged; only the soft
/// scale-down heuristic uses the discretionary fraction.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReservedOverheadBudgetPolicy([property: JsonRequired] string SchemaVersion,
    [property: JsonRequired] long FixedReservedMicroUsd, [property: JsonRequired] long MaximumMicroUsd,
    [property: JsonRequired] string EvidenceHash)
{
    public ReservedOverheadBudgetPolicy Validate()
    {
        if (SchemaVersion != "14B.reserved-overhead-policy.1" || MaximumMicroUsd is < 1 or > 1_000_000 ||
            FixedReservedMicroUsd < 0 || FixedReservedMicroUsd >= MaximumMicroUsd ||
            !Regex.IsMatch(EvidenceHash ?? "", "\\Asha256:[a-f0-9]{64}\\z"))
            throw new InvalidDataException("Invalid frozen reserved-overhead policy.");
        return this;
    }

    public decimal ScaleDownFraction(ControllerMetricSample sample)
    {
        Validate();
        var fixedUsd = FixedReservedMicroUsd / 1_000_000m;
        if (sample.BudgetLimitUsd != MaximumMicroUsd / 1_000_000m || sample.EstimatedCostUsd < fixedUsd)
            throw new InvalidDataException("Metric cost differs from frozen reserved-overhead policy.");
        return (sample.EstimatedCostUsd - fixedUsd) / (sample.BudgetLimitUsd - fixedUsd);
    }
}

public sealed record ControllerBounds(
    int MinimumDistinguishedBits = 2, int MaximumDistinguishedBits = 30,
    int MinimumBatchSize = 1, int MaximumBatchSize = 1024,
    int MinimumWorkers = 1, int MaximumWorkers = 8,
    int MinimumTaskAllocation = 1, int MaximumTaskAllocation = 8,
    int MinimumRestartLimit = 1, int MaximumRestartLimit = 32,
    int MinimumSamples = 3, int MovingWindow = 3, int HysteresisWindows = 2,
    int CooldownWindows = 2, double MaximumQueueUtilization = 0.80,
    double MaximumStoreLatencyMilliseconds = 50, double MaximumMemoryMegabytes = 512,
    decimal BudgetStopFraction = 0.95m, decimal BudgetScaleDownFraction = 0.80m,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ReservedOverheadBudgetPolicy? ReservedOverheadPolicy = null)
{
    public ControllerBounds Validate()
    {
        ReservedOverheadPolicy?.Validate();
        if (MinimumDistinguishedBits < 1 || MaximumDistinguishedBits < MinimumDistinguishedBits ||
            MinimumBatchSize < 1 || MaximumBatchSize < MinimumBatchSize || MinimumWorkers < 1 ||
            MaximumWorkers < MinimumWorkers || MinimumTaskAllocation < 1 || MaximumTaskAllocation < MinimumTaskAllocation ||
            MinimumRestartLimit < 1 || MaximumRestartLimit < MinimumRestartLimit || MinimumSamples < 1 ||
            MovingWindow < 1 || HysteresisWindows < 1 || CooldownWindows < 0 ||
            !double.IsFinite(MaximumQueueUtilization) || MaximumQueueUtilization is <= 0 or > 1 ||
            !double.IsFinite(MaximumStoreLatencyMilliseconds) || MaximumStoreLatencyMilliseconds <= 0 ||
            !double.IsFinite(MaximumMemoryMegabytes) || MaximumMemoryMegabytes <= 0 || BudgetStopFraction is <= 0 or > 1 ||
            BudgetScaleDownFraction is <= 0 or > 1 || BudgetScaleDownFraction > BudgetStopFraction)
            throw new ArgumentOutOfRangeException(nameof(ControllerBounds));
        return this;
    }
}

public enum ResourceCommandKind
{
    NoOp, StopForBudget, SetDistinguishedBits, SetBatchSize, SetWorkerCount,
    SetTaskAllocation, SetRestartLimit, SelectConfiguration, Rollback
}

public sealed record ResourceCommand(ResourceCommandKind Kind, string Value, string ReasonCode);

public sealed record ControllerDecision(
    long Sequence, ControllerMode Mode, string SourceEpochId, string TargetEpochId,
    string SourceConfigurationHash, string TargetConfigurationHash, string SourceExecutionProfileHash,
    string TargetExecutionProfileHash, bool RequiresNewEpoch, bool StopRequested,
    IReadOnlyList<ResourceCommand> Commands, string ReasonCode);

public sealed record ControllerReplayResult(
    ControllerMode Mode, IReadOnlyList<ControllerDecision> Decisions, ControllerParameters FinalParameters,
    long TotalSteps, int TotalDistinguishedPoints, decimal TotalEstimatedCostUsd, string ReplayHash);

public static class ControllerIdentity
{
    public static string ExecutionProfileHash(ControllerParameters value) => Hash(string.Join('|',
        "execution-profile-1.0", value.DistinguishedBits, value.BatchSize, value.WorkerCount,
        value.TaskAllocation, value.RestartLimit, value.ConfigurationHash, value.EpochId, value.ExperimentId));

    public static string EpochId(string current, long sequence, ControllerParameters next) =>
        "epoch-" + Hash(string.Join('|', "epoch-1.0", current, sequence, ExecutionProfileHash(next)))[7..23];

    public static string Hash(string value) => "sha256:" +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
}

public interface IAlgorithmResourceController
{
    ControllerMode Mode { get; }
    ControllerDecision Decide(IReadOnlyList<ControllerMetricSample> history, ControllerParameters current);
}

public sealed class DisabledController : IAlgorithmResourceController
{
    public ControllerMode Mode => ControllerMode.Disabled;
    public ControllerDecision Decide(IReadOnlyList<ControllerMetricSample> history, ControllerParameters current) =>
        ControllerDecisionFactory.Unchanged(Mode, history[^1].Sequence, current, "controller_disabled");
}

public sealed class StaticController : IAlgorithmResourceController
{
    public ControllerMode Mode => ControllerMode.Static;
    public ControllerDecision Decide(IReadOnlyList<ControllerMetricSample> history, ControllerParameters current) =>
        ControllerDecisionFactory.Unchanged(Mode, history[^1].Sequence, current, "static_policy");
}

public sealed class HeuristicAdaptiveController : IAlgorithmResourceController
{
    private readonly ControllerBounds _bounds;
    private long _lastChangeSequence = long.MinValue / 2;
    private int _pressureWindows;
    private int _densityWindows;
    private ControllerParameters? _rollback;

    public HeuristicAdaptiveController(ControllerBounds bounds)
    {
        // Decimal scale (0.80 vs 0.8) is not a policy change. JSON hosts normalize it.
        // Normalize before hashing so cold starts across C#/JS preserve identity.
        _bounds = bounds.Validate() with
        {
            BudgetStopFraction = decimal.Parse(bounds.BudgetStopFraction.ToString("G29", CultureInfo.InvariantCulture), CultureInfo.InvariantCulture),
            BudgetScaleDownFraction = decimal.Parse(bounds.BudgetScaleDownFraction.ToString("G29", CultureInfo.InvariantCulture), CultureInfo.InvariantCulture)
        };
    }
    public ControllerMode Mode => ControllerMode.HeuristicAdaptive;

    // Persist with campaign/decision CAS, never separately after applying a command.
    public HeuristicControllerMemory CaptureMemory() => new("14B.controller-memory.1",
        ControllerIdentity.Hash(JsonSerializer.Serialize(_bounds)),
        _lastChangeSequence < 0 ? null : _lastChangeSequence, _pressureWindows, _densityWindows, _rollback);

    public static HeuristicAdaptiveController Restore(ControllerBounds bounds, HeuristicControllerMemory memory)
    {
        var controller = new HeuristicAdaptiveController(bounds);
        if (memory.SchemaVersion != "14B.controller-memory.1" ||
            memory.BoundsHash != controller.CaptureMemory().BoundsHash ||
            memory.LastChangeSequence is < 0 || memory.PressureWindows < 0 || memory.DensityWindows < 0 ||
            memory.PressureWindows > bounds.HysteresisWindows || memory.DensityWindows > bounds.HysteresisWindows ||
            (memory.LastChangeSequence is null) != (memory.RollbackPoint is null))
            throw new InvalidDataException("Controller memory is invalid or belongs to different bounds.");
        if (memory.RollbackPoint is { } rollback) controller.ValidateCurrent(rollback);
        controller._lastChangeSequence = memory.LastChangeSequence ?? long.MinValue / 2;
        controller._pressureWindows = memory.PressureWindows;
        controller._densityWindows = memory.DensityWindows;
        controller._rollback = memory.RollbackPoint;
        return controller;
    }

    public ControllerDecision Decide(IReadOnlyList<ControllerMetricSample> history, ControllerParameters current)
    {
        if (history.Count == 0) throw new ArgumentException("At least one metric sample is required.", nameof(history));
        ValidateCurrent(current);
        foreach (var sample in history)
        {
            sample.Validate();
            _ = _bounds.ReservedOverheadPolicy?.ScaleDownFraction(sample);
        }
        var latest = history[^1];
        if (history.Any(s => s.ConfigurationHash != current.ConfigurationHash || s.EpochId != current.EpochId) ||
            history.Zip(history.Skip(1)).Any(pair => pair.First.Sequence >= pair.Second.Sequence))
            throw new InvalidOperationException("Metrics are not bound to the active epoch and configuration.");

        var window = history.TakeLast(Math.Min(_bounds.MovingWindow, history.Count)).ToArray();
        var observedSteps = window.Sum(x => x.Steps);
        // An idle window has no density estimate, including before early budget/sample exits.
        if (observedSteps == 0) _densityWindows = 0;
        var spentFraction = latest.EstimatedCostUsd / latest.BudgetLimitUsd;
        var scaleDownFraction = _bounds.ReservedOverheadPolicy?.ScaleDownFraction(latest) ?? spentFraction;
        if (spentFraction >= _bounds.BudgetStopFraction)
            return ControllerDecisionFactory.Stop(Mode, latest.Sequence, current, "budget_stop");
        if (history.Count < _bounds.MinimumSamples)
            return ControllerDecisionFactory.Unchanged(Mode, latest.Sequence, current, "minimum_samples");

        var comparable = window.All(x => x.ObservationComplete != false);
        var queue = window.Average(x => x.QueueUtilization);
        var latency = window.Average(x => x.StoreLatencyMilliseconds);
        var memoryMb = window.Average(x => x.MemoryBytes) / 1024d / 1024d;
        var failure = window.Sum(x => x.Failures + x.MissingWorkers);
        var slowdown = latest.StepsPerSecond < window.Max(x => x.StepsPerSecond) * 0.60;
        double? actualDensity = observedSteps > 0
            ? window.Sum(x => x.DistinguishedPoints) / (double)observedSteps : null;
        var expectedDensity = Math.Pow(2, -current.DistinguishedBits);
        var pressure = queue > _bounds.MaximumQueueUtilization || latency > _bounds.MaximumStoreLatencyMilliseconds ||
                       memoryMb > _bounds.MaximumMemoryMegabytes;
        _pressureWindows = comparable && pressure ? (int)Math.Min(_bounds.HysteresisWindows, (long)_pressureWindows + 1) : 0;
        _densityWindows = comparable && actualDensity.HasValue &&
            (actualDensity.Value < expectedDensity * 0.5 || actualDensity.Value > expectedDensity * 2)
            ? (int)Math.Min(_bounds.HysteresisWindows, (long)_densityWindows + 1) : 0;

        if (latest.Sequence - _lastChangeSequence <= _bounds.CooldownWindows)
            return ControllerDecisionFactory.Unchanged(Mode, latest.Sequence, current, "cooldown");

        var commands = new List<ResourceCommand>();
        var next = current;
        if (scaleDownFraction >= _bounds.BudgetScaleDownFraction)
        {
            var workers = Math.Max(_bounds.MinimumWorkers, current.WorkerCount - 1);
            var allocation = Math.Max(_bounds.MinimumTaskAllocation, current.TaskAllocation - 1);
            if (workers != current.WorkerCount) commands.Add(new(ResourceCommandKind.SetWorkerCount, workers.ToString(CultureInfo.InvariantCulture), "budget_scale_down"));
            if (allocation != current.TaskAllocation) commands.Add(new(ResourceCommandKind.SetTaskAllocation, allocation.ToString(CultureInfo.InvariantCulture), "budget_scale_down"));
            next = next with { WorkerCount = workers, TaskAllocation = allocation };
        }
        else if (failure > 0)
        {
            var workers = Math.Max(_bounds.MinimumWorkers, current.WorkerCount - 1);
            if (workers != current.WorkerCount) commands.Add(new(ResourceCommandKind.SetWorkerCount, workers.ToString(CultureInfo.InvariantCulture), "worker_failure"));
            next = next with { WorkerCount = workers };
        }
        else if (!comparable)
            return ControllerDecisionFactory.Unchanged(Mode, latest.Sequence, current, "incomplete_observation");
        else if (slowdown && queue < 0.5)
        {
            var workers = Math.Min(_bounds.MaximumWorkers, current.WorkerCount + 1);
            if (workers != current.WorkerCount) commands.Add(new(ResourceCommandKind.SetWorkerCount, workers.ToString(CultureInfo.InvariantCulture), "sudden_slowdown"));
            next = next with { WorkerCount = workers };
        }
        else if (_pressureWindows >= _bounds.HysteresisWindows)
        {
            var bits = Math.Min(_bounds.MaximumDistinguishedBits, current.DistinguishedBits + 1);
            var batch = Math.Min(_bounds.MaximumBatchSize, current.BatchSize * 2);
            if (bits != current.DistinguishedBits) commands.Add(new(ResourceCommandKind.SetDistinguishedBits, bits.ToString(CultureInfo.InvariantCulture), "store_pressure"));
            if (batch != current.BatchSize) commands.Add(new(ResourceCommandKind.SetBatchSize, batch.ToString(CultureInfo.InvariantCulture), "store_pressure"));
            next = next with { DistinguishedBits = bits, BatchSize = batch };
        }
        else if (_densityWindows >= _bounds.HysteresisWindows && actualDensity.HasValue &&
                 actualDensity.Value < expectedDensity * 0.5 && queue < 0.5)
        {
            var bits = Math.Max(_bounds.MinimumDistinguishedBits, current.DistinguishedBits - 1);
            if (bits != current.DistinguishedBits) commands.Add(new(ResourceCommandKind.SetDistinguishedBits, bits.ToString(CultureInfo.InvariantCulture), "dp_density_low"));
            next = next with { DistinguishedBits = bits };
        }
        else if (window.Sum(x => x.Restarts) >= _bounds.HysteresisWindows)
        {
            var limit = Math.Min(_bounds.MaximumRestartLimit, current.RestartLimit + 1);
            if (limit != current.RestartLimit) commands.Add(new(ResourceCommandKind.SetRestartLimit, limit.ToString(CultureInfo.InvariantCulture), "restart_pressure"));
            next = next with { RestartLimit = limit };
        }
        else
        {
            var collisions = window.Sum(x => x.InformativeCollisions + x.UninformativeCollisions);
            var uninformative = window.Sum(x => x.UninformativeCollisions);
            if (collisions >= 4 && uninformative * 2 > collisions && latest.ProposedConfigurationHash is { } proposed && proposed != current.ConfigurationHash)
            {
                commands.Add(new(ResourceCommandKind.SelectConfiguration, proposed, "uninformative_collisions"));
                next = next with { ConfigurationHash = proposed };
            }
        }

        if (commands.Count == 0) return ControllerDecisionFactory.Unchanged(Mode, latest.Sequence, current, "stable");
        _rollback = current;
        var provisional = next with { EpochId = current.EpochId, ExperimentId = current.ExperimentId };
        var epoch = ControllerIdentity.EpochId(current.EpochId, latest.Sequence, provisional);
        next = provisional with { EpochId = epoch, ExperimentId = current.ExperimentId + "-" + epoch };
        _lastChangeSequence = latest.Sequence;
        _pressureWindows = 0;
        _densityWindows = 0;
        return ControllerDecisionFactory.Changed(Mode, latest.Sequence, current, next, commands, commands[0].ReasonCode);
    }

    private void ValidateCurrent(ControllerParameters value)
    {
        if (!Regex.IsMatch(value.ConfigurationHash ?? "", "\\Asha256:[a-f0-9]{64}\\z") ||
            string.IsNullOrWhiteSpace(value.EpochId) || string.IsNullOrWhiteSpace(value.ExperimentId) ||
            value.DistinguishedBits < _bounds.MinimumDistinguishedBits || value.DistinguishedBits > _bounds.MaximumDistinguishedBits ||
            value.BatchSize < _bounds.MinimumBatchSize || value.BatchSize > _bounds.MaximumBatchSize ||
            value.WorkerCount < _bounds.MinimumWorkers || value.WorkerCount > _bounds.MaximumWorkers ||
            value.TaskAllocation < _bounds.MinimumTaskAllocation || value.TaskAllocation > _bounds.MaximumTaskAllocation ||
            value.RestartLimit < _bounds.MinimumRestartLimit || value.RestartLimit > _bounds.MaximumRestartLimit)
            throw new InvalidOperationException("Active parameters violate controller safety bounds.");
    }

    public ControllerDecision Rollback(long sequence, ControllerParameters current)
    {
        if (_rollback is null) return ControllerDecisionFactory.Unchanged(Mode, sequence, current, "no_rollback_point");
        var epoch = ControllerIdentity.EpochId(current.EpochId, sequence, _rollback);
        var restored = _rollback with { EpochId = epoch, ExperimentId = current.ExperimentId + "-" + epoch };
        _lastChangeSequence = sequence;
        var commands = new List<ResourceCommand>
        {
            new(ResourceCommandKind.SetDistinguishedBits, restored.DistinguishedBits.ToString(CultureInfo.InvariantCulture), "rollback"),
            new(ResourceCommandKind.SetBatchSize, restored.BatchSize.ToString(CultureInfo.InvariantCulture), "rollback"),
            new(ResourceCommandKind.SetWorkerCount, restored.WorkerCount.ToString(CultureInfo.InvariantCulture), "rollback"),
            new(ResourceCommandKind.SetTaskAllocation, restored.TaskAllocation.ToString(CultureInfo.InvariantCulture), "rollback"),
            new(ResourceCommandKind.SetRestartLimit, restored.RestartLimit.ToString(CultureInfo.InvariantCulture), "rollback")
        };
        if (restored.ConfigurationHash != current.ConfigurationHash)
            commands.Add(new(ResourceCommandKind.SelectConfiguration, restored.ConfigurationHash, "rollback"));
        commands.Add(new(ResourceCommandKind.Rollback, restored.ExecutionProfileHash, "rollback"));
        return ControllerDecisionFactory.Changed(Mode, sequence, current, restored,
            commands, "rollback");
    }
}

public sealed record HeuristicControllerMemory(string SchemaVersion, string BoundsHash,
    long? LastChangeSequence, int PressureWindows, int DensityWindows, ControllerParameters? RollbackPoint);

internal static class ControllerDecisionFactory
{
    public static ControllerDecision Unchanged(ControllerMode mode, long sequence, ControllerParameters state, string reason) =>
        new(sequence, mode, state.EpochId, state.EpochId, state.ConfigurationHash, state.ConfigurationHash,
            state.ExecutionProfileHash, state.ExecutionProfileHash, false, false,
            [new(ResourceCommandKind.NoOp, string.Empty, reason)], reason);

    public static ControllerDecision Stop(ControllerMode mode, long sequence, ControllerParameters state, string reason) =>
        new(sequence, mode, state.EpochId, state.EpochId, state.ConfigurationHash, state.ConfigurationHash,
            state.ExecutionProfileHash, state.ExecutionProfileHash, false, true,
            [new(ResourceCommandKind.StopForBudget, string.Empty, reason)], reason);

    public static ControllerDecision Changed(ControllerMode mode, long sequence, ControllerParameters current,
        ControllerParameters next, IReadOnlyList<ResourceCommand> commands, string reason) =>
        new(sequence, mode, current.EpochId, next.EpochId, current.ConfigurationHash, next.ConfigurationHash,
            current.ExecutionProfileHash, next.ExecutionProfileHash, true, false, commands, reason);
}

public static class ControllerReplay
{
    public static ControllerReplayResult Run(IReadOnlyList<ControllerMetricSample> trace, ControllerParameters initial,
        IAlgorithmResourceController controller)
    {
        if (trace.Count == 0) throw new ArgumentException("Trace is empty.", nameof(trace));
        var current = initial;
        var history = new List<ControllerMetricSample>();
        var decisions = new List<ControllerDecision>();
        long totalSteps = 0;
        var totalDp = 0;
        decimal totalCost = 0;
        foreach (var raw in trace.OrderBy(x => x.Sequence))
        {
            var sample = raw with { EpochId = current.EpochId, ConfigurationHash = current.ConfigurationHash };
            sample.Validate();
            history.Add(sample);
            totalSteps += sample.Steps;
            totalDp += sample.DistinguishedPoints;
            totalCost = Math.Max(totalCost, sample.EstimatedCostUsd);
            var decision = controller.Decide(history.Where(x => x.EpochId == current.EpochId).ToArray(), current);
            decisions.Add(decision);
            if (decision.StopRequested) break;
            if (!decision.RequiresNewEpoch) continue;
            current = Apply(current, decision);
            history.Clear();
        }
        var canonical = string.Join('\n', decisions.Select(d => string.Join('|', d.Sequence, d.Mode, d.SourceEpochId,
            d.TargetEpochId, d.SourceConfigurationHash, d.TargetConfigurationHash, d.SourceExecutionProfileHash,
            d.TargetExecutionProfileHash, d.RequiresNewEpoch, d.StopRequested, d.ReasonCode,
            string.Join(',', d.Commands.Select(c => $"{c.Kind}:{c.Value}:{c.ReasonCode}")))));
        return new(controller.Mode, decisions, current, totalSteps, totalDp, totalCost, ControllerIdentity.Hash(canonical));
    }

    private static ControllerParameters Apply(ControllerParameters current, ControllerDecision decision)
    {
        var next = current;
        foreach (var command in decision.Commands)
            next = command.Kind switch
            {
                ResourceCommandKind.SetDistinguishedBits => next with { DistinguishedBits = int.Parse(command.Value, CultureInfo.InvariantCulture) },
                ResourceCommandKind.SetBatchSize => next with { BatchSize = int.Parse(command.Value, CultureInfo.InvariantCulture) },
                ResourceCommandKind.SetWorkerCount => next with { WorkerCount = int.Parse(command.Value, CultureInfo.InvariantCulture) },
                ResourceCommandKind.SetTaskAllocation => next with { TaskAllocation = int.Parse(command.Value, CultureInfo.InvariantCulture) },
                ResourceCommandKind.SetRestartLimit => next with { RestartLimit = int.Parse(command.Value, CultureInfo.InvariantCulture) },
                ResourceCommandKind.SelectConfiguration => next with { ConfigurationHash = command.Value },
                _ => next
            };
        next = next with { EpochId = decision.TargetEpochId,
            ExperimentId = current.ExperimentId + "-" + decision.TargetEpochId };
        if (next.ExecutionProfileHash != decision.TargetExecutionProfileHash)
            throw new InvalidOperationException("Decision target identity does not match applied resource commands.");
        return next;
    }
}

public static class EpochCompatibility
{
    public static bool CanMerge(ControllerDecision boundary, DistinguishedPointScope left, DistinguishedPointScope right) =>
        !boundary.RequiresNewEpoch && left.Key == right.Key;
}

public static class ControllerMetricAdapter
{
    public static ControllerMetricSample FromSearch(long sequence, string epochId, string configurationHash,
        DistinguishedSearchMetrics metrics, int activeWorkers, int missingWorkers, decimal estimatedCostUsd,
        decimal budgetLimitUsd, string? proposedConfigurationHash = null) => new ControllerMetricSample(
            sequence, epochId, configurationHash, metrics.Steps, Math.Max(metrics.ElapsedSeconds, double.Epsilon),
            metrics.SubmittedPoints, metrics.PeakQueueDepth, metrics.QueueCapacity,
            metrics.MeanStoreLatencyMilliseconds, metrics.LeaseRetries, metrics.InformativeCollisions,
            metrics.UninformativeCollisions, metrics.ManagedMemoryBytes, metrics.InjectedFailures,
            activeWorkers, missingWorkers, estimatedCostUsd, budgetLimitUsd, proposedConfigurationHash).Validate();
}
