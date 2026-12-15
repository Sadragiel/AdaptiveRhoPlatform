using System.Diagnostics;
using System.Numerics;
using AdaptiveRho.Solvers;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Parallel;

public sealed record FloydSwitchPolicy(bool Enabled = false, long MemoryLimitBytes = 536870912,
    double QueuePressureThreshold = 0.95, double StoreLatencyThresholdMilliseconds = 100,
    int MinimumObservations = 3)
{
    public bool RequestsDrain(IReadOnlyList<ControllerMetricSample> samples)
    {
        if (MemoryLimitBytes <= 0 || !double.IsFinite(QueuePressureThreshold) || QueuePressureThreshold is <= 0 or > 1 ||
            !double.IsFinite(StoreLatencyThresholdMilliseconds) || StoreLatencyThresholdMilliseconds <= 0 || MinimumObservations < 1)
            throw new ArgumentException("Invalid Floyd-switch bounds.");
        if (!Enabled || samples.Count < MinimumObservations) return false;
        var window = samples.TakeLast(MinimumObservations).Select(s => s.Validate()).ToArray();
        if (window.Any(s => s.ObservationComplete != true || s.ConfigurationHash != window[0].ConfigurationHash ||
            s.EpochId != window[0].EpochId || s.EstimatedCostUsd >= s.BudgetLimitUsd)) return false;
        if (window.Zip(window.Skip(1)).Any(p => p.First.Sequence >= p.Second.Sequence)) return false;
        // A resource-pressure escape, not a claim that Floyd has better mixing or latency.
        return window.All(s => s.MemoryBytes >= MemoryLimitBytes ||
            s.QueueUtilization >= QueuePressureThreshold && s.StoreLatencyMilliseconds >= StoreLatencyThresholdMilliseconds);
    }
}

public sealed record FloydDrainBoundary(string EpochId, string ConfigurationHash, string CheckpointHash,
    int ActiveWorkers, int PendingSegments, bool DrainAcknowledged)
{
    public void Validate(RAddingWalkKernel kernel)
    {
        if (string.IsNullOrWhiteSpace(EpochId) || ConfigurationHash != kernel.Configuration.ConfigurationHash.Value ||
            !System.Text.RegularExpressions.Regex.IsMatch(CheckpointHash ?? "", "\\Asha256:[a-f0-9]{64}\\z") ||
            ActiveWorkers != 0 || PendingSegments != 0 || !DrainAcknowledged)
            throw new InvalidDataException("Floyd requires a persisted matching drained epoch boundary.");
    }
}

public enum BoundedFloydStatus { Solved, StepLimit, Deadline, UninformativeCollision, PeerSolved }
public sealed record BoundedFloydResult(BoundedFloydStatus Status, BigInteger? DiscreteLog, long GroupOperations,
    double ElapsedSeconds, string ConfigurationHash, string CheckpointHash);

/// <summary>Optional post-drain continuation. Caller persists the boundary and pinned
/// start before dispatch; replay repeats at most the same bounded work. It must NOT
/// release another epoch or start workers concurrently. No AWS operations here.</summary>
public static class BoundedFloydContinuation
{
    public static BoundedFloydResult Run(RAddingWalkKernel kernel, FloydDrainBoundary boundary,
        WalkState pinnedStart, int maximumGroupOperations, TimeSpan maximumDuration,
        Func<BigInteger?> acceptedPeerSolution, CancellationToken cancellationToken = default)
    {
        boundary.Validate(kernel);
        if (maximumGroupOperations < 3 || maximumDuration <= TimeSpan.Zero || maximumDuration > TimeSpan.FromMinutes(5))
            throw new ArgumentException("Floyd continuation must be bounded to at most five minutes.");
        if (kernel.Configuration.Features.NonBacktracking)
            throw new NotSupportedException("DP-to-Floyd non-backtracking continuation is not yet accepted; use DP for this variant.");
        var q = kernel.Subgroup.Order.Value;
        if (pinnedStart.A < 0 || pinnedStart.A >= q || pinnedStart.B < 0 || pinnedStart.B >= q ||
            !kernel.Subgroup.Contains(pinnedStart.Point) || pinnedStart.LastIncrementIndex is < 0 ||
            pinnedStart.LastIncrementIndex >= kernel.Configuration.R)
            throw new InvalidDataException("Invalid pinned start.");
        kernel.AssertInvariant(pinnedStart);
        var timer = Stopwatch.StartNew();
        long operations = 0;
        var tortoise = pinnedStart;
        var hare = pinnedStart;
        BoundedFloydResult Result(BoundedFloydStatus status, BigInteger? scalar = null) =>
            new(status, scalar, operations, timer.Elapsed.TotalSeconds, boundary.ConfigurationHash, boundary.CheckpointHash);
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (acceptedPeerSolution() is { } peer)
            {
                if (peer < 0 || peer >= q || !kernel.Subgroup.Curve.Multiply(kernel.Subgroup.Generator, peer).Equals(kernel.Target))
                    throw new InvalidDataException("Invalid peer result.");
                return Result(BoundedFloydStatus.PeerSolved, peer);
            }
            if (timer.Elapsed >= maximumDuration) return Result(BoundedFloydStatus.Deadline);
            if (operations + 3 > maximumGroupOperations) return Result(BoundedFloydStatus.StepLimit);
            tortoise = kernel.Advance(tortoise);
            hare = kernel.Advance(kernel.Advance(hare));
            operations += 3;
            if (!tortoise.Point.Equals(hare.Point)) continue;
            // Collision equation verifies kG=Q independently; point equality is
            // deliberately not advertised as equality of a stateful walk state.
            return CollisionResolver.TryResolve(kernel.Subgroup, kernel.Target, tortoise, hare, out var solved)
                ? Result(BoundedFloydStatus.Solved, solved) : Result(BoundedFloydStatus.UninformativeCollision);
        }
    }
}
