using System.Collections.Concurrent;
using System.Numerics;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Parallel;
using AdaptiveRho.Walks;

namespace AdaptiveRho.DistributedTests;

public sealed class BoundedPartitionSearchTests
{
    internal static (RAddingWalkKernel Kernel, DistinguishedPointScope Scope, BoundedCampaignState Campaign) Fixture(int workers)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(17), 2, 2, new FullCurveOrder(19));
        var subgroup = new PrimeSubgroup(curve, curve.Point(5, 1), new SubgroupOrder(19));
        var target = curve.Multiply(subgroup.Generator, 7);
        var entries = Enumerable.Range(0, 8).Select(index =>
        {
            var a = new BigInteger((index * index + 2) % 19); var b = new BigInteger((3 * index + 1) % 19);
            while ((a + 7 * b) % 19 == 0) a = (a + 1) % 19;
            return new WalkIncrement(a, b, curve.Add(curve.Multiply(subgroup.Generator, a), curve.Multiply(target, b)));
        });
        var configuration = WalkConfiguration.Create(new("bounded-dp-test"), new("bounded-context"),
            new("bounded-curve"), new("bounded-subgroup"), WalkPartition.Sha256PointModR,
            WalkArithmeticMode.AffineWeierstrass, 1010, entries, Enumerable.Range(0, 8), new(), new(256, 8));
        var scope = new DistinguishedPointScope(new("bounded-search"), configuration.ContextId, configuration.CurveId,
            configuration.SubgroupId, configuration.ConfigurationHash);
        var campaign = BoundedCampaignState.Create(new("14B.epoch-plan.1", "bounded-local",
            new(1, 4, workers, 2, 3, configuration.ConfigurationHash.Value, "initial", scope.ExperimentId.Value),
            2, 2, 3, 2000), 300, 100);
        return (new(subgroup, target, configuration), scope, campaign);
    }

    private static DistinguishedSearchSettings Settings => new(1, 64, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3);

    [Fact]
    public async Task RealKernelPartitionsAgreeUnderSequentialAndParallelScheduling()
    {
        static async Task<(string[] Walks, long Steps, BigInteger? Secret)> Run(int workers)
        {
            var (kernel, scope, state) = Fixture(workers);
            var shared = new InMemoryDistinguishedPointStore(kernel.Subgroup, kernel.Target);
            var leases = new[] { new RecordingLeases(), new RecordingLeases() };
            var results = new List<BoundedPartitionResult>();
            async Task<BoundedPartitionResult> Execute(BoundedCampaignState admitted, int partition) =>
                await BoundedPartitionSearch.RunAsync(admitted, "ticket-" + partition, 1, kernel, scope, Settings,
                    shared, 1000, leases[partition]);
            if (workers == 1)
            {
                for (var p = 0; p < 2; p++)
                {
                    state = state.Reserve("ticket-" + p, state.Boundary.Plan.PlanHash, p, 1000);
                    results.Add(await Execute(state, p));
                    state = state.RecordOutcome("ticket-" + p, 1, PartitionOutcome.Succeeded).ObserveTaskStopped("ticket-" + p, 1);
                }
            }
            else
            {
                state = state.Reserve("ticket-0", state.Boundary.Plan.PlanHash, 0, 1000)
                    .Reserve("ticket-1", state.Boundary.Plan.PlanHash, 1, 1000);
                var snapshot = state;
                results.AddRange(await Task.WhenAll(Task.Run(() => Execute(snapshot, 0)), Task.Run(() => Execute(snapshot, 1))));
                for (var p = 0; p < 2; p++)
                    state = state.RecordOutcome("ticket-" + p, 1, PartitionOutcome.Succeeded).ObserveTaskStopped("ticket-" + p, 1);
            }
            state = state.CloseCurrentEpoch(true, "bounded-local-work-drained");
            Assert.Equal(0, state.ActiveReservations); Assert.Equal(200, state.ReservedMicroUsd);
            for (var p = 0; p < 2; p++)
            {
                Assert.Equal(state.Boundary.Plan.WalkIndices(p, 64).Select(i => $"walk-{i:D8}"), leases[p].Walks.Order());
                var result = Assert.Single(results.Where(r => r.Partition == p));
                Assert.Equal(state.Boundary.Plan.PlanHash, result.PlanHash); Assert.Equal(2, result.LogicalPartitions);
            }
            Assert.Equal(new BigInteger(7), shared.AcceptedDiscreteLog);
            Assert.Equal(kernel.Target, kernel.Subgroup.Curve.Multiply(kernel.Subgroup.Generator, shared.AcceptedDiscreteLog!.Value));
            return (leases.SelectMany(l => l.Walks).Order().ToArray(), results.Sum(r => r.Search.Metrics.Steps), shared.AcceptedDiscreteLog);
        }
        var serial = await Run(1); var parallel = await Run(2);
        Assert.Equal(serial.Walks, parallel.Walks); Assert.Equal(64, serial.Walks.Distinct().Count());
        Assert.Equal(serial.Steps, parallel.Steps); Assert.Equal(serial.Secret, parallel.Secret);
        // Do not compare order-sensitive collision classification or runtime observations.
    }

    [Fact]
    public async Task AdapterRejectsUnadmittedStaleAndOversubscribedExecution()
    {
        var (kernel, scope, state) = Fixture(2);
        var shared = new InMemoryDistinguishedPointStore(kernel.Subgroup, kernel.Target);
        await Assert.ThrowsAsync<InvalidOperationException>(() => BoundedPartitionSearch.RunAsync(state, "missing", 1,
            kernel, scope, Settings, shared, 1000));
        state = state.Reserve("ticket", state.Boundary.Plan.PlanHash, 0, 1000);
        await Assert.ThrowsAsync<InvalidDataException>(() => BoundedPartitionSearch.RunAsync(state, "ticket", 1,
            kernel, scope, Settings with { WorkerCount = 2 }, shared, 1000));
        await Assert.ThrowsAsync<InvalidOperationException>(() => BoundedPartitionSearch.RunAsync(state, "ticket", 2,
            kernel, scope, Settings, shared, 1000));
        await Assert.ThrowsAsync<InvalidOperationException>(() => BoundedPartitionSearch.RunAsync(state, "ticket", 1,
            kernel, scope, Settings, shared, 2000));
        state = state.RecordOutcome("ticket", 1, PartitionOutcome.Failed).ObserveTaskStopped("ticket", 1);
        await Assert.ThrowsAsync<InvalidOperationException>(() => BoundedPartitionSearch.RunAsync(state, "ticket", 1,
            kernel, scope, Settings, shared, 1000));
    }

    private sealed class RecordingLeases : IWalkLeaseSource
    {
        private readonly InMemoryWalkLeaseSource _inner = new(8);
        public ConcurrentBag<string> Walks { get; } = [];
        public async ValueTask EnqueueAsync(WalkSegment segment, CancellationToken cancellationToken)
        { Walks.Add(segment.WalkId.Value); await _inner.EnqueueAsync(segment, cancellationToken); }
        public ValueTask<SegmentLease?> AcquireAsync(string workerId, TimeSpan duration, CancellationToken cancellationToken) => _inner.AcquireAsync(workerId, duration, cancellationToken);
        public ValueTask HeartbeatAsync(SegmentLease lease, TimeSpan duration, CancellationToken cancellationToken) => _inner.HeartbeatAsync(lease, duration, cancellationToken);
        public ValueTask CompleteAsync(SegmentLease lease, CancellationToken cancellationToken) => _inner.CompleteAsync(lease, cancellationToken);
        public ValueTask AbandonAsync(SegmentLease lease, CancellationToken cancellationToken) => _inner.AbandonAsync(lease, cancellationToken);
        public ValueTask<int> RecoverExpiredAsync(DateTimeOffset now, CancellationToken cancellationToken) => _inner.RecoverExpiredAsync(now, cancellationToken);
        public int RetryCount => _inner.RetryCount;
        public int PendingCount => _inner.PendingCount;
        public bool NoPendingWork => _inner.NoPendingWork;
        public void CompleteAdding() => _inner.CompleteAdding();
    }
}
