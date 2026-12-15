using System.Numerics;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class DistinguishedSearchTelemetryTests
{
    [Fact]
    public async Task FinishingSearchDrainsOutstandingProgressBeforePublishingFinal()
    {
        var f = BoundedPartitionSearchTests.Fixture(1);
        var messages = new List<bool>();
        var points = new DelayedStore(new InMemoryDistinguishedPointStore(f.Kernel.Subgroup, f.Kernel.Target));
        await new ParallelDistinguishedSearchEngine(f.Kernel, f.Scope,
            new(1, 2, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3), points,
            telemetry: new(TimeSpan.FromMilliseconds(10), 128, async (sample, token) =>
            {
                // Search completes while the first periodic frame is awaiting ACK.
                if (!sample.Final) await Task.Delay(250, token);
                token.ThrowIfCancellationRequested();
                messages.Add(sample.Final);
            })).RunAsync();
        Assert.Equal(2, messages.Count); Assert.False(messages[0]); Assert.True(messages[1]);
    }

    [Fact]
    public async Task ActualSearchPublishesScopedMonotonicCountersAndExactFinalSnapshot()
    {
        var fixture = BoundedPartitionSearchTests.Fixture(1);
        var state = fixture.Campaign.Reserve("telemetry", fixture.Campaign.Boundary.Plan.PlanHash, 0, 1000);
        var sink = new List<BoundedPartitionProgress>();
        var points = new DelayedStore(new InMemoryDistinguishedPointStore(fixture.Kernel.Subgroup, fixture.Kernel.Target));
        var result = await BoundedPartitionSearch.RunWithProgressAsync(state, "telemetry", 1, fixture.Kernel, fixture.Scope,
            new(1, 64, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3), points, 1000,
            progress: (sample, token) => { token.ThrowIfCancellationRequested(); sink.Add(sample); return ValueTask.CompletedTask; },
            progressInterval: TimeSpan.FromMilliseconds(10), maximumProgressSamples: 128);
        Assert.True(sink.Count >= 2);
        Assert.Single(sink.Where(s => s.Telemetry.Final));
        Assert.True(sink[^1].Telemetry.Final);
        Assert.All(sink, s =>
        {
            Assert.Equal(state.Boundary.Plan.PlanHash, s.PlanHash); Assert.Equal("telemetry", s.Token);
            Assert.Equal(1, s.Fence); Assert.Equal(0, s.Partition); Assert.Equal(2, s.LogicalPartitions);
            Assert.Equal(fixture.Scope.ExperimentId.Value, s.Telemetry.ExperimentId);
            Assert.Equal(fixture.Kernel.Configuration.ConfigurationHash.Value, s.Telemetry.ConfigurationHash);
        });
        Assert.True(sink.Zip(sink.Skip(1)).All(p => p.First.Telemetry.Sequence < p.Second.Telemetry.Sequence &&
            p.First.Telemetry.ElapsedSeconds <= p.Second.Telemetry.ElapsedSeconds && p.First.Telemetry.Steps <= p.Second.Telemetry.Steps));
        var final = sink[^1].Telemetry;
        Assert.Equal(result.Search.Metrics.Steps, final.Steps);
        Assert.Equal(result.Search.Metrics.SubmittedPoints, final.SubmittedPoints);
        Assert.Equal(result.Search.Metrics.InformativeCollisions, final.InformativeCollisions);
        Assert.Equal(0, final.QueueDepth);
    }

    [Fact]
    public async Task TelemetryFailureOrEnvelopeExhaustionStopsSearchRatherThanSilentlyDroppingEvidence()
    {
        var f = BoundedPartitionSearchTests.Fixture(1);
        var settings = new DistinguishedSearchSettings(1, 64, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3);
        var points = new DelayedStore(new InMemoryDistinguishedPointStore(f.Kernel.Subgroup, f.Kernel.Target));
        await Assert.ThrowsAsync<IOException>(() => new ParallelDistinguishedSearchEngine(f.Kernel, f.Scope, settings, points,
            telemetry: new(TimeSpan.FromMilliseconds(10), 64, (_, _) => throw new IOException("injected telemetry transport failure"))).RunAsync());
        var other = new DelayedStore(new InMemoryDistinguishedPointStore(f.Kernel.Subgroup, f.Kernel.Target));
        await Assert.ThrowsAsync<InvalidOperationException>(() => new ParallelDistinguishedSearchEngine(f.Kernel, f.Scope, settings, other,
            telemetry: new(TimeSpan.FromMilliseconds(10), 2, (_, _) => ValueTask.CompletedTask)).RunAsync());
    }

    private sealed class DelayedStore(IDistinguishedPointStore inner) : IDistinguishedPointStore
    {
        public int StoredPointCount => inner.StoredPointCount;
        public BigInteger? AcceptedDiscreteLog => inner.AcceptedDiscreteLog;
        public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken token)
        { await Task.Delay(30, token); return await inner.SubmitAsync(batch, token); }
    }
}
