using System.Globalization;
using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Parallel;
using AdaptiveRho.Walks;

namespace AdaptiveRho.DistributedTests;

public sealed class DistinguishedPointEngineTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    public async Task StoreFaultSurvivesProducerCancellation(int workers)
    {
        var original = new IOException("synthetic store fault");
        var store = new FaultStore((_, _) => ValueTask.FromException<DistinguishedBatchResult>(original));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var error = await Assert.ThrowsAsync<IOException>(() => FaultEngine(store, workers, 1, 512).RunAsync(deadline.Token));
        Assert.Same(original, error);
        Assert.Equal(0, store.Active);
        Assert.False(deadline.IsCancellationRequested);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(128)]
    public async Task ExternalCancellationNeverReturnsSuccessfulPartialResult(int capacity)
    {
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var store = new FaultStore(async (_, token) =>
        {
            cancellation.Cancel();
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException("unreachable");
        });
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => FaultEngine(store, 2, capacity, 4).RunAsync(cancellation.Token));
        Assert.Equal(0, store.Active);
    }

    [Fact]
    public async Task WorkerFaultDrainsPeerBeforeReturning()
    {
        var bothEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var calls = 0;
        var original = new IOException("peer failure");
        var store = new FaultStore(async (_, token) =>
        {
            if (Interlocked.Increment(ref calls) == 1)
            {
                await bothEntered.Task.WaitAsync(token);
                throw original;
            }
            bothEntered.TrySetResult();
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException("unreachable");
        });
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        Assert.Same(original, await Assert.ThrowsAsync<IOException>(() => FaultEngine(store, 2, 1, 512).RunAsync(deadline.Token)));
        Assert.Equal(2, calls);
        Assert.Equal(0, store.Active);
        Assert.False(deadline.IsCancellationRequested);
    }

    [Fact]
    public async Task UnrequestedStoreCancellationIsNotSuccess()
    {
        var original = new OperationCanceledException("independent dependency cancellation");
        var store = new FaultStore((_, _) => ValueTask.FromException<DistinguishedBatchResult>(original));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        Assert.Same(original, await Assert.ThrowsAsync<OperationCanceledException>(() => FaultEngine(store, 1, 1, 512).RunAsync(deadline.Token)));
        Assert.False(deadline.IsCancellationRequested);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ProducerAndRecoveryFaultsStopAndDrainPeers(bool recovery)
    {
        var original = new IOException(recovery ? "recovery fault" : "producer fault");
        var leases = new FaultLeases(original, recovery);
        var store = new FaultStore(async (_, token) =>
        {
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException("unreachable");
        });
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        Assert.Same(original, await Assert.ThrowsAsync<IOException>(() => FaultEngine(store, 2, 1, 512, leases).RunAsync(deadline.Token)));
        Assert.Equal(0, store.Active);
        Assert.False(deadline.IsCancellationRequested);
    }

    private sealed class FaultLeases(Exception error, bool recovery) : IWalkLeaseSource
    {
        private readonly InMemoryWalkLeaseSource inner = new(1);
        public ValueTask EnqueueAsync(WalkSegment segment, CancellationToken token) => recovery
            ? inner.EnqueueAsync(segment, token) : ValueTask.FromException(error);
        public ValueTask<int> RecoverExpiredAsync(DateTimeOffset now, CancellationToken token) => recovery
            ? ValueTask.FromException<int>(error) : inner.RecoverExpiredAsync(now, token);
        public ValueTask<SegmentLease?> AcquireAsync(string worker, TimeSpan duration, CancellationToken token) => inner.AcquireAsync(worker, duration, token);
        public ValueTask HeartbeatAsync(SegmentLease lease, TimeSpan duration, CancellationToken token) => inner.HeartbeatAsync(lease, duration, token);
        public ValueTask CompleteAsync(SegmentLease lease, CancellationToken token) => inner.CompleteAsync(lease, token);
        public ValueTask AbandonAsync(SegmentLease lease, CancellationToken token) => inner.AbandonAsync(lease, token);
        public int RetryCount => inner.RetryCount;
        public int PendingCount => inner.PendingCount;
        public bool NoPendingWork => inner.NoPendingWork;
        public void CompleteAdding() => inner.CompleteAdding();
    }

    private static ParallelDistinguishedSearchEngine FaultEngine(IDistinguishedPointStore store, int workers, int capacity, int walks, IWalkLeaseSource? leases = null)
    {
        var (subgroup, target) = Context(7);
        var configuration = Configuration(subgroup, target, 7);
        return new(new(subgroup, target, configuration), Scope(configuration.ConfigurationHash),
            new(workers, walks, 1, 64, 1, capacity, TimeSpan.FromSeconds(2), 3), store, leases);
    }

    private sealed class FaultStore(Func<CompressedDistinguishedPointBatch, CancellationToken, ValueTask<DistinguishedBatchResult>> submit)
        : IDistinguishedPointStore
    {
        public int Active;
        public int StoredPointCount => 0;
        public BigInteger? AcceptedDiscreteLog => null;
        public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Active);
            try { return await submit(batch, cancellationToken); }
            finally { Interlocked.Decrement(ref Active); }
        }
    }

    [Fact]
    public void PredicateIsInvariantUnderNegationAndRejectsIdentity()
    {
        var (subgroup, _) = Context(7);
        for (var scalar = 1; scalar < 19; scalar++)
        {
            var point = subgroup.Curve.Multiply(subgroup.Generator, scalar);
            Assert.Equal(DistinguishedPredicate.IsDistinguished(point, 3),
                DistinguishedPredicate.IsDistinguished(subgroup.Curve.Negate(point), 3));
        }
        Assert.False(DistinguishedPredicate.IsDistinguished(subgroup.Curve.Identity, 1));
    }

    [Fact]
    public void BrotliBatchRoundTripsAndDetectsCorruption()
    {
        var (subgroup, _) = Context(7);
        var record = Record(subgroup.Curve.Multiply(subgroup.Generator, 7), 7, 0, "walk-a", Scope(Configuration(7).ConfigurationHash));
        var batch = DistinguishedPointBatchCodec.Encode([record]);
        Assert.Equal(record, Assert.Single(DistinguishedPointBatchCodec.Decode(batch)));
        var corrupt = batch with { Payload = batch.Payload.Select((value, index) => index == 0 ? (byte)(value ^ 1) : value).ToArray() };
        Assert.Throws<InvalidDataException>(() => DistinguishedPointBatchCodec.Decode(corrupt));
    }

    [Fact]
    public async Task StoreSeparatesRetriesDuplicatesCollisionKindsAndIdentityScopes()
    {
        var (subgroup, target) = Context(7);
        var hash = Configuration(7).ConfigurationHash;
        var scope = Scope(hash);
        var point = target;
        var store = new InMemoryDistinguishedPointStore(subgroup, target);
        var first = Record(point, 7, 0, "walk-a", scope);
        Assert.Equal(DistinguishedInsertKind.Accepted, Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([first]), default)).Kind);
        Assert.Equal(DistinguishedInsertKind.RetryDuplicateDelivery, Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([first]), default)).Kind);
        var sameWalk = Record(point, 0, 1, "walk-a", scope, "segment-same");
        Assert.Equal(DistinguishedInsertKind.DuplicateState, Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([sameWalk]), default)).Kind);

        var uninformativeScope = Scope(new("sha256:" + new string('1', 64)));
        var uninformativeA = Record(point, 7, 0, "walk-u1", uninformativeScope, "segment-u1");
        var uninformativeB = Record(point, 26, 0, "walk-u2", uninformativeScope, "segment-u2");
        await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([uninformativeA]), default);
        Assert.Equal(DistinguishedInsertKind.UninformativeCollision,
            Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([uninformativeB]), default)).Kind);

        var informative = Record(point, 0, 1, "walk-b", scope, "segment-b");
        var solved = Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([informative]), default));
        Assert.Equal(DistinguishedInsertKind.InformativeCollision, solved.Kind);
        Assert.Equal(new BigInteger(7), solved.DiscreteLog);

        var otherScope = Scope(new("sha256:" + new string('2', 64)));
        var isolated = Record(point, 1, 1, "walk-c", otherScope, "segment-c");
        Assert.Equal(DistinguishedInsertKind.Accepted,
            Single(await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([isolated]), default)).Kind);
    }

    [Fact]
    public async Task DurableAdapterReplaysIdempotentlyAfterRestart()
    {
        var (subgroup, target) = Context(7);
        var path = Path.Combine(Path.GetTempPath(), "adaptive-rho-step10", Guid.NewGuid().ToString("N"), "dp.log");
        var record = Record(target, 7, 0, "walk-durable", Scope(Configuration(7).ConfigurationHash));
        await using (var first = new DurableFileDistinguishedPointStore(path, subgroup, target))
            await first.SubmitAsync(DistinguishedPointBatchCodec.Encode([record]), default);
        await using var reopened = new DurableFileDistinguishedPointStore(path, subgroup, target);
        Assert.Equal(1, reopened.StoredPointCount);
        var retry = Single(await reopened.SubmitAsync(DistinguishedPointBatchCodec.Encode([record]), default));
        Assert.Equal(DistinguishedInsertKind.RetryDuplicateDelivery, retry.Kind);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    [InlineData(8)]
    public async Task MultiWorkerKnownAnswerSolvesRepeatedly(int workers)
    {
        for (var repetition = 0; repetition < 3; repetition++)
        {
            var (subgroup, target) = Context(7);
            var configuration = Configuration(subgroup, target, 7);
            var store = new InMemoryDistinguishedPointStore(subgroup, target);
            var engine = new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), Scope(configuration.ConfigurationHash),
                new(workers, 96, 1, 64, 4, 3, TimeSpan.FromSeconds(2), 3), store);
            var result = await engine.RunAsync();
            Assert.Equal(new BigInteger(7), result.DiscreteLog);
            Assert.True(result.Metrics.StoredPoints < 96);
            Assert.True(result.Metrics.DistinguishedRate > 0);
            Assert.NotNull(result.FirstVerifiedObservationSeconds);
            Assert.InRange(result.FirstVerifiedObservationSeconds!.Value, 0, result.Metrics.ElapsedSeconds);
            Assert.InRange(result.DrainAfterObservationSeconds!.Value, 0, result.Metrics.ElapsedSeconds);
        }
    }

    [Fact]
    public async Task PilotPairedStartsDoNotDependOnMethodExperimentIdOrWorkerCount()
    {
        var (subgroup, target) = Context(7);
        var configuration = Configuration(subgroup, target, 7);
        var scope = Scope(configuration.ConfigurationHash);
        var settings = new DistinguishedSearchSettings(1, 96, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3)
            { PairedStartSeed = 7619 };
        var first = await new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), scope, settings,
            new InMemoryDistinguishedPointStore(subgroup, target)).RunAsync();
        var second = await new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration),
            scope with { ExperimentId = new("other-method") }, settings with { WorkerCount = 2 },
            new InMemoryDistinguishedPointStore(subgroup, target)).RunAsync();
        Assert.Equal(first.DiscreteLog, second.DiscreteLog);
        Assert.Equal(first.Metrics.Steps, second.Metrics.Steps);
        Assert.Equal(first.Metrics.SubmittedPoints, second.Metrics.SubmittedPoints);
    }

    [Fact]
    public async Task WorkerLossRetriesWithoutChangingLogicalSolution()
    {
        var (subgroup, target) = Context(11);
        var configuration = Configuration(subgroup, target, 11);
        var failed = 0;
        var engine = new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), Scope(configuration.ConfigurationHash),
            new(4, 96, 1, 64, 3, 2, TimeSpan.FromMilliseconds(100), 3),
            new InMemoryDistinguishedPointStore(subgroup, target),
            injectFailure: lease => lease.Attempt == 1 && Interlocked.CompareExchange(ref failed, 1, 0) == 0);
        var result = await engine.RunAsync();
        Assert.Equal(new BigInteger(11), result.DiscreteLog);
        Assert.Equal(1, result.Metrics.InjectedFailures);
        Assert.Equal(1, result.Metrics.LeaseRetries);
    }

    [Fact]
    public async Task ExpiredLeaseIsRecoveredWithANewAttempt()
    {
        var source = new InMemoryWalkLeaseSource(1);
        var segment = new WalkSegment("segment-expired", new("walk-expired"), 1, 1, 8);
        await source.EnqueueAsync(segment, default);
        var first = Assert.IsType<SegmentLease>(await source.AcquireAsync("worker-lost", TimeSpan.FromMilliseconds(1), default));
        Assert.Equal(1, first.Attempt);
        var recovered = await source.RecoverExpiredAsync(first.ExpiresAt.AddTicks(1), default);
        Assert.Equal(1, recovered);
        var second = Assert.IsType<SegmentLease>(await source.AcquireAsync("worker-replacement", TimeSpan.FromSeconds(1), default));
        Assert.Equal(2, second.Attempt);
        await source.CompleteAsync(second, default);
        source.CompleteAdding();
        Assert.Equal(1, source.RetryCount);
    }

    [Fact]
    public async Task ReorderedDeliveriesProduceTheSameVerifiedLogarithm()
    {
        var (subgroup, target) = Context(7);
        var scope = Scope(Configuration(7).ConfigurationHash);
        var records = new[] { Record(target, 7, 0, "walk-a", scope, "segment-a"),
                              Record(target, 0, 1, "walk-b", scope, "segment-b") };
        foreach (var ordered in new[] { records, records.Reverse().ToArray() })
        {
            var store = new InMemoryDistinguishedPointStore(subgroup, target);
            foreach (var record in ordered) await store.SubmitAsync(DistinguishedPointBatchCodec.Encode([record]), default);
            Assert.Equal(new BigInteger(7), store.AcceptedDiscreteLog);
        }
    }

    [Fact]
    public async Task CancellationAndBackpressureTerminateGracefully()
    {
        var (subgroup, target) = Context(7);
        var configuration = Configuration(subgroup, target, 7);
        var engine = new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), Scope(configuration.ConfigurationHash),
            new(4, 10_000, 4, 1024, 16, 1, TimeSpan.FromSeconds(1), 2),
            new InMemoryDistinguishedPointStore(subgroup, target));
        using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(20));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => engine.RunAsync(cancellation.Token));
    }

    [Fact]
    public async Task PartialFinalBatchIsFlushedBeforeLeaseCompletion()
    {
        var (subgroup, target) = Context(7);
        var configuration = Configuration(subgroup, target, 7);
        var engine = new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), Scope(configuration.ConfigurationHash),
            new(1, 5, 1, 64, 4, 1, TimeSpan.FromSeconds(1), 2),
            new InMemoryDistinguishedPointStore(subgroup, target));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        var result = await engine.RunAsync(timeout.Token);
        Assert.Equal(5, result.Metrics.SubmittedPoints);
    }

    [Fact]
    public async Task Step09ArtifactLoadsAndRunsWithItsDeclaredHash()
    {
        var root = FindRoot();
        var policyPath = Path.Combine(root, "artifacts", "selections", "step09-smoke", "context-000000",
            "selected-configurations", "multi_criteria.json");
        var contextPath = Path.Combine(root, "artifacts", "generated", "step06-smoke", "contexts", "000000.json");
        using var contextJson = JsonDocument.Parse(File.ReadAllText(contextPath));
        var c = contextJson.RootElement;
        var curve = new ShortWeierstrassCurve(new PrimeModulus(Parse(c.GetProperty("modulus").GetString()!)),
            Parse(c.GetProperty("a").GetString()!), Parse(c.GetProperty("b").GetString()!),
            new FullCurveOrder(Parse(c.GetProperty("full_curve_order").GetString()!)));
        var g = c.GetProperty("generator");
        var subgroup = new PrimeSubgroup(curve, curve.Point(Parse(g.GetProperty("x").GetString()!),
            Parse(g.GetProperty("y").GetString()!)),
            new SubgroupOrder(Parse(c.GetProperty("subgroup_order").GetString()!)));
        var q = c.GetProperty("target");
        var target = curve.Point(Parse(q.GetProperty("x").GetString()!), Parse(q.GetProperty("y").GetString()!));
        using var policy = JsonDocument.Parse(File.ReadAllText(policyPath));
        var configuration = WalkConfigurationJson.Load(policy.RootElement.GetProperty("walk_configuration").GetRawText(), curve);
        Assert.Equal(policy.RootElement.GetProperty("configuration_hash").GetString(), configuration.ConfigurationHash.Value);
        var scope = new DistinguishedPointScope(new("step10-artifact"), configuration.ContextId, configuration.CurveId,
            configuration.SubgroupId, configuration.ConfigurationHash);
        var result = await new ParallelDistinguishedSearchEngine(new(subgroup, target, configuration), scope,
            new(4, 128, 1, 256, 4, 4, TimeSpan.FromSeconds(2), 3),
            new InMemoryDistinguishedPointStore(subgroup, target)).RunAsync();
        Assert.Equal(Parse(c.GetProperty("validation_scalar").GetString()!), result.DiscreteLog);
    }

    private static DistinguishedInsertResult Single(DistinguishedBatchResult result) => Assert.Single(result.Results);

    private static DistinguishedPointScope Scope(ConfigurationHash hash) =>
        new(new("step10-test"), new("rho-test-context"), new("rho-test-curve"), new("rho-test-subgroup"), hash);

    private static DistinguishedPointRecord Record(WeierstrassPoint point, int alpha, int beta, string walk,
        DistinguishedPointScope scope, string segment = "segment-a")
    {
        var prototype = new DistinguishedPointRecord
        {
            ExperimentId = scope.ExperimentId.Value, ContextId = scope.ContextId.Value, CurveId = scope.CurveId.Value,
            SubgroupId = scope.SubgroupId.Value, ConfigurationHash = scope.ConfigurationHash.Value,
            WalkId = walk, WorkerId = "worker-test", SegmentId = segment, LeaseAttempt = 1,
            X = point.X.Value.ToString(CultureInfo.InvariantCulture), Y = point.Y.Value.ToString(CultureInfo.InvariantCulture),
            Alpha = alpha.ToString(CultureInfo.InvariantCulture), Beta = beta.ToString(CultureInfo.InvariantCulture),
            SegmentStartAlpha = "1", SegmentStartBeta = "1", SegmentSteps = 1, StepCount = 1,
            DistinguishedBits = 1, RecordId = string.Empty,
        };
        return prototype with { RecordId = DistinguishedPointRecord.ComputeRecordId(prototype) };
    }

    private static (PrimeSubgroup Subgroup, WeierstrassPoint Target) Context(int secret)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(17), 2, 2, new FullCurveOrder(19));
        var subgroup = new PrimeSubgroup(curve, curve.Point(5, 1), new SubgroupOrder(19));
        return (subgroup, curve.Multiply(subgroup.Generator, secret));
    }

    private static WalkConfiguration Configuration(int secret)
    {
        var (subgroup, target) = Context(secret);
        return Configuration(subgroup, target, secret);
    }

    private static WalkConfiguration Configuration(PrimeSubgroup subgroup, WeierstrassPoint target, int secret)
    {
        var entries = Enumerable.Range(0, 8).Select(index =>
        {
            var alpha = new BigInteger((index * index + 2) % 19);
            var beta = new BigInteger((3 * index + 1) % 19);
            while ((alpha + secret * beta) % 19 == 0) alpha = (alpha + 1) % 19;
            return new WalkIncrement(alpha, beta, subgroup.Curve.Add(subgroup.Curve.Multiply(subgroup.Generator, alpha),
                subgroup.Curve.Multiply(target, beta)));
        });
        return WalkConfiguration.Create(new("dp-test"), new("rho-test-context"), new("rho-test-curve"), new("rho-test-subgroup"),
            WalkPartition.Sha256PointModR, WalkArithmeticMode.AffineWeierstrass, 1010, entries,
            Enumerable.Range(0, 8), new(), new(256, 8));
    }

    private static string FindRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "AdaptiveRhoPlatform.sln"))) directory = directory.Parent;
        return directory?.FullName ?? throw new DirectoryNotFoundException();
    }

    private static BigInteger Parse(string value) => BigInteger.Parse(value, CultureInfo.InvariantCulture);
}
