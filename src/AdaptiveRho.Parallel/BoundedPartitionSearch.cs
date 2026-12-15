using AdaptiveRho.Walks;

namespace AdaptiveRho.Parallel;

public sealed record BoundedPartitionResult(string PlanHash, string Token, int Fence, int Partition,
    int LogicalPartitions, DistinguishedSearchResult Search);

/// <summary>
/// In-process scientific adapter. The host must own/reconcile the durable ticket before calling;
/// this snapshot cannot authorize AWS dispatch or provide a distributed fencing barrier.
/// </summary>
public static class BoundedPartitionSearch
{
    public static Task<BoundedPartitionResult> RunAsync(BoundedCampaignState campaign,
        string token, int fence, RAddingWalkKernel kernel, DistinguishedPointScope scope,
        DistinguishedSearchSettings settings, IDistinguishedPointStore store, long nowUnixSeconds,
        IWalkLeaseSource? leases = null, CancellationToken cancellationToken = default) =>
        RunCoreAsync(campaign, token, fence, kernel, scope, settings, store, nowUnixSeconds,
            leases, null, null, 64, cancellationToken);

    public static Task<BoundedPartitionResult> RunWithProgressAsync(BoundedCampaignState campaign,
        string token, int fence, RAddingWalkKernel kernel, DistinguishedPointScope scope,
        DistinguishedSearchSettings settings, IDistinguishedPointStore store, long nowUnixSeconds,
        Func<BoundedPartitionProgress, CancellationToken, ValueTask> progress,
        TimeSpan? progressInterval = null, int maximumProgressSamples = 64,
        IWalkLeaseSource? leases = null, CancellationToken cancellationToken = default) =>
        RunCoreAsync(campaign, token, fence, kernel, scope, settings, store, nowUnixSeconds,
            leases, progress ?? throw new ArgumentNullException(nameof(progress)), progressInterval, maximumProgressSamples, cancellationToken);

    private static async Task<BoundedPartitionResult> RunCoreAsync(BoundedCampaignState campaign,
        string token, int fence, RAddingWalkKernel kernel, DistinguishedPointScope scope,
        DistinguishedSearchSettings settings, IDistinguishedPointStore store, long nowUnixSeconds,
        IWalkLeaseSource? leases, Func<BoundedPartitionProgress, CancellationToken, ValueTask>? progress,
        TimeSpan? progressInterval, int maximumProgressSamples, CancellationToken cancellationToken)
    {
        campaign.Validate(); settings.Validate();
        var plan = campaign.Boundary.Plan;
        var ticket = campaign.Starts.SingleOrDefault(s => s.Token == token);
        if (ticket is null || ticket.Fence != fence || ticket.PlanHash != plan.PlanHash ||
            ticket.TaskStopped || ticket.Outcome != PartitionOutcome.Unknown ||
            campaign.Boundary.Stopped || campaign.Closures.Any(c => c.EpochId == ticket.EpochId) ||
            nowUnixSeconds < 0 || nowUnixSeconds >= plan.DeadlineUnixSeconds)
            throw new InvalidOperationException("Ticket is not executable in the current epoch.");
        if (settings.WorkerCount != 1 || settings.DistinguishedBits != plan.Parameters.DistinguishedBits ||
            settings.BatchSize != plan.Parameters.BatchSize || settings.MaxLeaseAttempts > plan.Parameters.RestartLimit ||
            scope.ExperimentId.Value != plan.Parameters.ExperimentId ||
            kernel.Configuration.ConfigurationHash.Value != plan.Parameters.ConfigurationHash)
            throw new InvalidDataException("Scientific settings differ from the admitted execution profile.");
        // One runtime worker per ticket. Plan concurrency never changes logical walk ownership.
        var search = await new ParallelDistinguishedSearchEngine(kernel, scope, settings, store, leases,
            partitionIndex: ticket.Partition, partitionCount: plan.LogicalPartitions,
            telemetry: progress is null ? null : new SearchTelemetryOptions(progressInterval ?? TimeSpan.FromSeconds(5),
                maximumProgressSamples, (sample, token) => progress(new(plan.PlanHash, ticket.Token, ticket.Fence,
                    ticket.Partition, plan.LogicalPartitions, sample), token)))
            .RunAsync(cancellationToken).ConfigureAwait(false);
        return new(plan.PlanHash, ticket.Token, ticket.Fence, ticket.Partition, plan.LogicalPartitions, search);
    }
}
