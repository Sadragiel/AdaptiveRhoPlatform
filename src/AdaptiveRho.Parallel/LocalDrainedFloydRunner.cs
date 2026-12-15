using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Parallel;

/// <summary>Local experimental DP-to-Floyd bridge, never a cloud dispatch grant.
/// A crash after intent without a complete receipt is ambiguous and fails closed;
/// it never silently repeats bounded computation or releases another epoch.</summary>
public static class LocalDrainedFloydRunner
{
    public static BoundedFloydResult Run(LocalAdaptiveSessionStore store, string expectedStateHash,
        string journalDirectory, RAddingWalkKernel kernel, WalkState start, int maximumOperations,
        TimeSpan duration, Func<BigInteger?> peerSolution, long nowUnixSeconds, CancellationToken token = default)
    {
        if (!Path.IsPathFullyQualified(journalDirectory)) throw new ArgumentException("Absolute journal required.");
        return store.WithClosedEpoch(expectedStateHash, state =>
        {
            var plan = state.Campaign.Boundary.Plan;
            if (nowUnixSeconds < 0 || nowUnixSeconds >= plan.DeadlineUnixSeconds ||
                duration.TotalSeconds > plan.DeadlineUnixSeconds - nowUnixSeconds)
                throw new InvalidOperationException("Continuation exceeds the original epoch deadline.");
            if (maximumOperations < 3 || duration <= TimeSpan.Zero || duration > TimeSpan.FromMinutes(5))
                throw new ArgumentException("Bounded continuation required.");
            if (kernel.Configuration.Features.NonBacktracking) throw new NotSupportedException("Stateful NB continuation unsupported.");
            kernel.AssertInvariant(start);
            var boundary = new FloydDrainBoundary(plan.Parameters.EpochId, plan.Parameters.ConfigurationHash,
                expectedStateHash, 0, 0, true);
            boundary.Validate(kernel);
            var input = JsonSerializer.Serialize(new { expectedStateHash, boundary, maximumOperations,
                durationTicks = duration.Ticks, a = start.A.ToString(System.Globalization.CultureInfo.InvariantCulture),
                b = start.B.ToString(System.Globalization.CultureInfo.InvariantCulture), start.LastIncrementIndex,
                identity = start.Point.IsIdentity, x = start.Point.IsIdentity ? null : start.Point.X.Value.ToString(System.Globalization.CultureInfo.InvariantCulture),
                y = start.Point.IsIdentity ? null : start.Point.Y.Value.ToString(System.Globalization.CultureInfo.InvariantCulture) });
            Directory.CreateDirectory(journalDirectory);
            if ((File.GetAttributes(journalDirectory) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException("Linked journal refused.");
            var intentPath = Path.Combine(journalDirectory, "floyd-intent.json");
            var resultPath = Path.Combine(journalDirectory, "floyd-result.json");
            if (File.Exists(intentPath))
            {
                if (File.ReadAllText(intentPath) != input) throw new InvalidDataException("Continuation identity changed.");
                if (!File.Exists(resultPath)) throw new InvalidOperationException("Unknown continuation outcome; reconcile, do not automatically rerun.");
                var saved = JsonSerializer.Deserialize<Receipt>(File.ReadAllText(resultPath)) ?? throw new InvalidDataException("Invalid receipt.");
                if (saved.InputHash != ControllerIdentity.Hash(input) || saved.ResultHash != ControllerIdentity.Hash(saved.ResultJson))
                    throw new InvalidDataException("Continuation receipt mismatch.");
                var result = JsonSerializer.Deserialize<PortableResult>(saved.ResultJson)!;
                BigInteger? k = result.DiscreteLog is null ? null : BigInteger.Parse(result.DiscreteLog, System.Globalization.CultureInfo.InvariantCulture);
                if (k is not null && (k < 0 || k >= kernel.Subgroup.Order.Value || !kernel.Subgroup.Curve.Multiply(kernel.Subgroup.Generator, k.Value).Equals(kernel.Target)))
                    throw new InvalidDataException("Stored answer failed independent verification.");
                return new(result.Status, k, result.GroupOperations, result.ElapsedSeconds, boundary.ConfigurationHash, boundary.CheckpointHash);
            }
            if (File.Exists(resultPath)) throw new InvalidDataException("Result without persisted intent.");
            WriteExclusive(intentPath, input);
            var computed = BoundedFloydContinuation.Run(kernel, boundary, start, maximumOperations, duration, peerSolution, token);
            var json = JsonSerializer.Serialize(new PortableResult(computed.Status, computed.DiscreteLog?.ToString(System.Globalization.CultureInfo.InvariantCulture),
                computed.GroupOperations, computed.ElapsedSeconds));
            WriteExclusive(resultPath, JsonSerializer.Serialize(new Receipt(ControllerIdentity.Hash(input), json, ControllerIdentity.Hash(json))));
            return computed;
        });
    }

    private sealed record PortableResult(BoundedFloydStatus Status, string? DiscreteLog, long GroupOperations, double ElapsedSeconds);
    private sealed record Receipt(string InputHash, string ResultJson, string ResultHash);
    private static void WriteExclusive(string path, string json)
    {
        using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        stream.Write(System.Text.Encoding.UTF8.GetBytes(json)); stream.Flush(true);
    }
}
