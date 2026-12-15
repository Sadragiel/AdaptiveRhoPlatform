using System.Text.Json.Serialization;

namespace AdaptiveRho.Parallel;

/// <summary>
/// Cumulative monotonic worker counters, NOT a global controller metric window.
/// The host must bind plan/token/fence and deduplicate before forming deltas.
/// Queue/memory are instantaneous; concurrent counter reads are not an atomic
/// scientific measurement. The final post-drain snapshot is authoritative.
/// </summary>
public sealed record DistinguishedSearchTelemetry([property: JsonRequired] long Sequence,
    [property: JsonRequired] string ExperimentId, [property: JsonRequired] string ConfigurationHash,
    [property: JsonRequired] double ElapsedSeconds, [property: JsonRequired] long Steps,
    [property: JsonRequired] int SubmittedPoints, [property: JsonRequired] int QueueDepth,
    [property: JsonRequired] int QueueCapacity, [property: JsonRequired] int LeaseRetries,
    [property: JsonRequired] int Failures, [property: JsonRequired] int InformativeCollisions,
    [property: JsonRequired] int UninformativeCollisions, [property: JsonRequired] long MemoryBytes,
    [property: JsonRequired] long StoreSubmissions, [property: JsonRequired] double StoreLatencyMilliseconds,
    [property: JsonRequired] bool Final);

public sealed record SearchTelemetryOptions(TimeSpan Interval, int MaximumSamples,
    Func<DistinguishedSearchTelemetry, CancellationToken, ValueTask> Publish)
{
    public SearchTelemetryOptions Validate()
    {
        if (Interval < TimeSpan.FromMilliseconds(10) || Interval > TimeSpan.FromSeconds(60) ||
            MaximumSamples is < 2 or > 128 || Publish is null)
            throw new ArgumentOutOfRangeException(nameof(SearchTelemetryOptions));
        return this;
    }
}

public sealed record BoundedPartitionProgress([property: JsonRequired] string PlanHash,
    [property: JsonRequired] string Token, [property: JsonRequired] int Fence, [property: JsonRequired] int Partition,
    [property: JsonRequired] int LogicalPartitions, [property: JsonRequired] DistinguishedSearchTelemetry Telemetry);
