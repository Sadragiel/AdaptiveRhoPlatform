using System.Numerics;
using System.Diagnostics;
using AdaptiveRho.Domain;
using AdaptiveRho.Parallel;
using static AdaptiveRho.DistributedTests.AdaptiveCampaignSessionTests;

namespace AdaptiveRho.DistributedTests;

public sealed class AdaptiveScientificLocalRunnerTests
{
    [Fact]
    public async Task RealWorkersFeedDurableControllerWindowsWhileTasksAreRunning()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-observed-" + Guid.NewGuid().ToString("N"));
        try
        {
            var f = BoundedPartitionSearchTests.Fixture(2);
            var plan = f.Campaign.Boundary.Plan with { SchemaVersion = "14B.epoch-plan.2", MaximumTotalStarts = 10 };
            var session = AdaptiveCampaignSession.Create(plan,
                new(MinimumDistinguishedBits: 1, MaximumWorkers: 2, HysteresisWindows: 32), 10000, 100,
                telemetryPolicy: new(100, 4000, 1000));
            var store = new LocalAdaptiveSessionStore(directory, plan.CampaignId); store.Create(session);
            var timer = Stopwatch.StartNew(); long Now() => 1000000 + timer.ElapsedMilliseconds;
            var points = new SlowMeasuredStore(new InMemoryDistinguishedPointStore(f.Kernel.Subgroup, f.Kernel.Target));
            var measured = new List<ControllerMetricSample>();
            var result = await new AdaptiveScientificLocalRunner(store, () => Now() / 1000).DrainObservedEpochAsync(
                (campaign, ticket, publish, token) => BoundedPartitionSearch.RunWithProgressAsync(campaign, ticket.Token,
                    ticket.Fence, f.Kernel, f.Scope, new(1, 64, 1, 64, 4, 8, TimeSpan.FromSeconds(2), 3),
                    points, Now() / 1000, publish, TimeSpan.FromMilliseconds(25), 128, cancellationToken: token),
                r => { if (r.Search.DiscreteLog is { } d) Assert.Equal(f.Kernel.Target, f.Kernel.Subgroup.Curve.Multiply(f.Kernel.Subgroup.Generator, d)); },
                Now, s =>
                {
                    measured.AddRange(s.Window.Where(m => m.ObservationComplete == true));
                    return .0001m; // Explicit synthetic cost fixture, not a claimed cloud bill.
                });
            Assert.Equal(2, result.Length); Assert.All(result, r => Assert.False(r.Failed));
            Assert.NotEmpty(measured); Assert.All(measured, m => Assert.Equal(2, m.ActiveWorkers));
            Assert.Equal(new BigInteger(7), points.AcceptedDiscreteLog);
            var final = new LocalAdaptiveSessionStore(directory, plan.CampaignId).Read();
            Assert.Equal(0, final.Campaign.ActiveReservations); Assert.Equal(2, final.Tasks.Length); Assert.Equal(2, final.Results.Length);
            Assert.Equal(2, final.Telemetry!.LastSeen.Length); Assert.True(final.LastMetricSequence >= 1);
            Assert.Equal(200, final.Campaign.ReservedMicroUsd);
        }
        finally { foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory); }
    }

    [Fact]
    public async Task ObserverErrorCancelsAndWaitsForActualWorkersBeforeReleasingCapacity()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-observer-fault-" + Guid.NewGuid().ToString("N"));
        try
        {
            var f = Fresh();
            var s = AdaptiveCampaignSession.Create(f.Campaign.Boundary.Plan, f.Bounds, 10000, 100, telemetryPolicy: new(100));
            var store = new LocalAdaptiveSessionStore(directory, s.Campaign.Boundary.Plan.CampaignId); store.Create(s);
            var timer = Stopwatch.StartNew(); long Now() => 1000000 + timer.ElapsedMilliseconds;
            var ended = 0;
            await Assert.ThrowsAsync<IOException>(() => new AdaptiveScientificLocalRunner(store, () => Now() / 1000).DrainObservedEpochAsync(
                async (_, _, _, token) =>
                {
                    try { await Task.Delay(10000, token); throw new InvalidOperationException("not expected"); }
                    finally { Interlocked.Increment(ref ended); }
                }, _ => { }, Now, _ => throw new IOException("injected trusted observer failure")));
            Assert.Equal(2, ended); Assert.Equal(0, store.Read().Campaign.ActiveReservations);
            Assert.Equal(2, store.Read().Campaign.Starts.Length); Assert.All(store.Read().Campaign.Starts, t => Assert.Equal(PartitionOutcome.Failed, t.Outcome));
        }
        finally { foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory); }
    }

    private sealed class SlowMeasuredStore(IDistinguishedPointStore inner) : IDistinguishedPointStore
    {
        public int StoredPointCount => inner.StoredPointCount;
        public BigInteger? AcceptedDiscreteLog => inner.AcceptedDiscreteLog;
        public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken token)
        { await Task.Delay(450, token); return await inner.SubmitAsync(batch, token); }
    }

    private static readonly int[] ExpectedConcurrency = [2, 1, 2];
    [Fact]
    public async Task ActualSolverCompletesThreeEpochsWithTwoOneTwoWorkersAndOneReplacement()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-scientific-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var fixture = BoundedPartitionSearchTests.Fixture(2);
            var plan = fixture.Campaign.Boundary.Plan with { SchemaVersion = "14B.epoch-plan.2", MaximumTotalStarts = 10 };
            var session = AdaptiveCampaignSession.Create(plan,
                new(MinimumDistinguishedBits: 1, MaximumWorkers: 2, MinimumSamples: 1, MovingWindow: 2, CooldownWindows: 0), 10000, 100);
            var store = new LocalAdaptiveSessionStore(directory, plan.CampaignId); store.Create(session);
            var concurrency = new List<int>(); var failureInjected = 0;
            for (var epoch = 0; epoch < 3; epoch++)
            {
                // Reopening the persisted host on EACH epoch tests real serialization/restore.
                store = new LocalAdaptiveSessionStore(directory, plan.CampaignId);
                var current = store.Read().Campaign.Boundary.Plan;
                concurrency.Add(current.Parameters.WorkerCount);
                var points = new InMemoryDistinguishedPointStore(fixture.Kernel.Subgroup, fixture.Kernel.Target);
                var scope = fixture.Scope with { ExperimentId = new ExperimentId(current.Parameters.ExperimentId) };
                var settings = new DistinguishedSearchSettings(1, 64, current.Parameters.DistinguishedBits, 64,
                    current.Parameters.BatchSize, 8, TimeSpan.FromSeconds(2), current.Parameters.RestartLimit);
                var runner = new AdaptiveScientificLocalRunner(store, () => 1000);
                var outputs = await runner.DrainEpochAsync(async (campaign, ticket, token) =>
                {
                    // Explicit local failure injection, not an AWS/Spot interruption claim.
                    if (epoch == 0 && ticket.Partition == 0 && Interlocked.CompareExchange(ref failureInjected, 1, 0) == 0)
                        throw new IOException("injected local worker failure");
                    return await BoundedPartitionSearch.RunAsync(campaign, ticket.Token, ticket.Fence,
                        fixture.Kernel, scope, settings, points, 1000, cancellationToken: token);
                }, result =>
                {
                    if (result.Search.DiscreteLog is { } d)
                        Assert.Equal(fixture.Kernel.Target, fixture.Kernel.Subgroup.Curve.Multiply(fixture.Kernel.Subgroup.Generator, d));
                });
                Assert.Equal(new BigInteger(7), points.AcceptedDiscreteLog);
                Assert.Equal(2, outputs.Count(r => !r.Failed));
                Assert.Equal(epoch == 0 ? 1 : 0, outputs.Count(r => r.Failed));
                var s = store.Read();
                Assert.Equal(0, s.Campaign.ActiveReservations);
                var actual = outputs.First(r => !r.Failed).Result!.Search.Metrics;
                var telemetry = ControllerMetricAdapter.FromSearch(10, current.Parameters.EpochId,
                    current.Parameters.ConfigurationHash, actual, 0, 0, 0, .01m);
                Assert.Equal(actual.Steps, telemetry.Steps); Assert.Equal(actual.SubmittedPoints, telemetry.DistinguishedPoints);
                Assert.True(telemetry.WindowSeconds > 0);
                s = store.Apply(Command(s, "close") with { Succeeded = true, Reason = "verified-actual-solver" }).State;
                if (epoch == 2) break;
                // Deterministic policy trace isolates scheduling from nondeterministic local timings.
                // It is not evidence that this tiny ECDLP benefits from additional workers.
                ControllerMetricSample Sample(long seq, long steps, int failures = 0) => Metric(s, seq, steps, failures);
                if (epoch == 1)
                    s = store.Apply(Command(s, "metrics") with { Sample = Sample(1, 800), ExecutionProfileHash = current.Parameters.ExecutionProfileHash }).State;
                s = store.Apply(Command(s, "metrics") with { Sample = Sample(epoch == 0 ? 0 : 2, epoch == 0 ? 800 : 160, epoch == 0 ? 1 : 0),
                    ExecutionProfileHash = current.Parameters.ExecutionProfileHash }).State;
                Assert.NotNull(s.Campaign.Boundary.Pending);
                store.Apply(Command(s, "activate"));
            }
            Assert.Equal(ExpectedConcurrency, concurrency);
            var final = store.Read();
            Assert.Equal(7, final.Campaign.Starts.Length); Assert.Equal(700, final.Campaign.ReservedMicroUsd);
            Assert.Equal(3, final.Campaign.Closures.Length); Assert.All(final.Campaign.Closures, c => Assert.True(c.Completed));
            Assert.Single(final.Campaign.Starts.Where(s => s.Fence == 2));
            Assert.Equal(3, final.Campaign.Starts.Select(s => s.PlanHash).Distinct().Count());
        }
        finally
        {
            foreach (var file in Directory.GetFiles(directory)) File.Delete(file);
            Directory.Delete(directory);
        }
    }

    [Fact]
    public async Task RestartNeverRedispatchesAnUnresolvedPriorReservation()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-unresolved-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new LocalAdaptiveSessionStore(directory, "adaptive-local"); store.Create(Fresh());
            store.Apply(Command(store.Read(), "reserve") with { Token = "uncertain", Partition = 0 });
            var calls = 0;
            var host = new AdaptiveScientificLocalRunner(new LocalAdaptiveSessionStore(directory, "adaptive-local"), () => 1000);
            await Assert.ThrowsAsync<InvalidOperationException>(() => host.DrainEpochAsync((_, _, _) =>
            { calls++; throw new InvalidOperationException("must not run"); }, _ => { }));
            Assert.Equal(0, calls); Assert.Equal(100, store.Read().Campaign.ReservedMicroUsd);
        }
        finally
        {
            foreach (var file in Directory.GetFiles(directory)) File.Delete(file);
            Directory.Delete(directory);
        }
    }
}
