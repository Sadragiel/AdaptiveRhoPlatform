using AdaptiveRho.Domain;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class AdaptiveControllerTests
{
    private static readonly string ConfigA = Hash('a');
    private static readonly string ConfigB = Hash('b');

    [Fact]
    public void ReplayIsDeterministicAndBaselinesUseSameWorkload()
    {
        var trace = Enumerable.Range(0, 7).Select(i => Sample(i, queue: i >= 2 ? 9 : 1, latency: i >= 2 ? 80 : 5)).ToArray();
        var first = ControllerReplay.Run(trace, Initial(), new HeuristicAdaptiveController(Bounds()));
        var second = ControllerReplay.Run(trace, Initial(), new HeuristicAdaptiveController(Bounds()));
        var stat = ControllerReplay.Run(trace, Initial(), new StaticController());
        var disabled = ControllerReplay.Run(trace, Initial(), new DisabledController());

        Assert.Equal(first.ReplayHash, second.ReplayHash);
        Assert.Equal(first.Decisions.Select(x => x.ReasonCode), second.Decisions.Select(x => x.ReasonCode));
        Assert.Equal(stat.TotalSteps, first.TotalSteps);
        Assert.Equal(disabled.TotalSteps, first.TotalSteps);
        Assert.NotEqual(stat.ReplayHash, first.ReplayHash);
        Assert.Contains(first.Decisions, decision => decision.RequiresNewEpoch);
        Assert.DoesNotContain(stat.Decisions, decision => decision.RequiresNewEpoch);
    }

    [Fact]
    public void HysteresisRejectsOneNoisyDensityWindow()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new List<ControllerMetricSample> { Sample(0), Sample(1), Sample(2, dp: 1) };
        Assert.False(controller.Decide(history, Initial()).RequiresNewEpoch);
        history.Add(Sample(3));
        Assert.False(controller.Decide(history, Initial()).RequiresNewEpoch);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(5)]
    public void ZeroTransitionWindowDoesNotUseDensity(int distinguishedPoints)
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = Enumerable.Range(0, 3)
            .Select(i => Sample(i, steps: 0, dp: distinguishedPoints) with { ObservationComplete = true }).ToList();
        for (var i = 0; i < 3; i++)
        {
            var decision = controller.Decide(history, Initial());
            Assert.False(decision.RequiresNewEpoch);
            Assert.DoesNotContain(decision.Commands, command => command.ReasonCode == "dp_density_low");
            Assert.Equal(0, controller.CaptureMemory().DensityWindows);
            history.Add(Sample(history.Count, steps: 0, dp: distinguishedPoints) with { ObservationComplete = true });
        }
    }

    [Fact]
    public void UndefinedDensityResetsConfirmationSequence()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        controller.Decide([Sample(0, dp: 0), Sample(1, dp: 0), Sample(2, dp: 0)], Initial());
        Assert.Equal(1, controller.CaptureMemory().DensityWindows);
        var idle = new[] { Sample(3, steps: 0, dp: 0), Sample(4, steps: 0, dp: 0), Sample(5, steps: 0, dp: 0) };
        Assert.False(controller.Decide(idle, Initial()).RequiresNewEpoch);
        Assert.Equal(0, controller.CaptureMemory().DensityWindows);
        var resumed = new List<ControllerMetricSample> { Sample(6, dp: 0), Sample(7, dp: 0), Sample(8, dp: 0) };
        Assert.False(controller.Decide(resumed, Initial()).RequiresNewEpoch);
        Assert.Equal(1, controller.CaptureMemory().DensityWindows);
        resumed.Add(Sample(9, dp: 0));
        Assert.Equal("dp_density_low", controller.Decide(resumed, Initial()).ReasonCode);
    }

    [Fact]
    public void UndefinedDensityResetsConfirmationsBeforeMinimumSamplesExit()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        controller.Decide([Sample(0, dp: 0), Sample(1, dp: 0), Sample(2, dp: 0)], Initial());
        Assert.Equal(1, controller.CaptureMemory().DensityWindows);
        var decision = controller.Decide([Sample(3, steps: 0, dp: 0)], Initial());
        Assert.Equal("minimum_samples", decision.ReasonCode);
        Assert.Equal(0, controller.CaptureMemory().DensityWindows);
        Assert.False(decision.RequiresNewEpoch);
    }

    [Theory]
    [InlineData("budget_stop")]
    [InlineData("budget_scale_down")]
    [InlineData("worker_failure")]
    [InlineData("store_pressure")]
    public void UndefinedDensityPreservesIndependentResourceDecisions(string reason)
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        controller.Decide([Sample(0, dp: 0), Sample(1, dp: 0), Sample(2, dp: 0)], Initial());
        Assert.Equal(1, controller.CaptureMemory().DensityWindows);
        ControllerMetricSample Idle(long sequence) => Sample(sequence, steps: 0, dp: 0,
            cost: reason == "budget_stop" ? 19m : reason == "budget_scale_down" ? 16.1m : 1m,
            missing: reason == "worker_failure" ? 1 : 0,
            queue: reason == "store_pressure" ? 9 : 1,
            latency: reason == "store_pressure" ? 90 : 5);
        var history = reason == "budget_stop" ? new List<ControllerMetricSample> { Idle(3) }
            : new List<ControllerMetricSample> { Idle(3), Idle(4), Idle(5) };
        var decision = controller.Decide(history, Initial());
        if (reason == "store_pressure")
        {
            Assert.False(decision.RequiresNewEpoch);
            history.Add(Idle(6));
            decision = controller.Decide(history, Initial());
        }
        Assert.Equal(reason, decision.ReasonCode);
        Assert.Equal(0, controller.CaptureMemory().DensityWindows);
        if (reason == "budget_stop") Assert.True(decision.StopRequested);
        else Assert.True(decision.RequiresNewEpoch);
        Assert.DoesNotContain(decision.Commands, command => command.ReasonCode == "dp_density_low");
    }

    [Fact]
    public void DensityUsesPositiveAggregateEvenWhenSomeSamplesHaveNoTransitions()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new List<ControllerMetricSample> { Sample(0, steps: 0, dp: 0),
            Sample(1, steps: 0, dp: 0), Sample(2, dp: 0) };
        Assert.False(controller.Decide(history, Initial()).RequiresNewEpoch);
        Assert.Equal(1, controller.CaptureMemory().DensityWindows);
        history.Add(Sample(3, dp: 0));
        Assert.Equal("dp_density_low", controller.Decide(history, Initial()).ReasonCode);
    }

    [Fact]
    public void SustainedStorePressureChangesOnlyAtNewEpochWithinBounds()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new List<ControllerMetricSample> { Sample(0, queue: 9, latency: 90), Sample(1, queue: 9, latency: 90), Sample(2, queue: 9, latency: 90) };
        Assert.False(controller.Decide(history, Initial()).RequiresNewEpoch);
        history.Add(Sample(3, queue: 9, latency: 90));
        var decision = controller.Decide(history, Initial());

        Assert.True(decision.RequiresNewEpoch);
        Assert.NotEqual(decision.SourceExecutionProfileHash, decision.TargetExecutionProfileHash);
        Assert.Equal("store_pressure", decision.ReasonCode);
        Assert.Contains(decision.Commands, x => x.Kind == ResourceCommandKind.SetDistinguishedBits && x.Value == "5");
        Assert.Contains(decision.Commands, x => x.Kind == ResourceCommandKind.SetBatchSize && x.Value == "32");
    }

    [Fact]
    public void MissingWorkerAndSuddenSlowdownProduceRateLimitedCommands()
    {
        var missing = new HeuristicAdaptiveController(Bounds()).Decide(
            [Sample(0), Sample(1), Sample(2, missing: 1)], Initial());
        Assert.Contains(missing.Commands, x => x.Kind == ResourceCommandKind.SetWorkerCount && x.Value == "3");

        var slowdown = new HeuristicAdaptiveController(Bounds()).Decide(
            [Sample(0, steps: 20_000), Sample(1, steps: 20_000), Sample(2, steps: 5_000)], Initial());
        Assert.Contains(slowdown.Commands, x => x.Kind == ResourceCommandKind.SetWorkerCount && x.Value == "5");
    }

    [Fact]
    public void BudgetScaleDownAndExhaustionNeverExceedGuard()
    {
        var scale = new HeuristicAdaptiveController(Bounds()).Decide(
            [Sample(0, cost: 16.1m), Sample(1, cost: 16.1m), Sample(2, cost: 16.1m)], Initial());
        Assert.Contains(scale.Commands, x => x.Kind == ResourceCommandKind.SetWorkerCount && x.Value == "3");
        Assert.Contains(scale.Commands, x => x.Kind == ResourceCommandKind.SetTaskAllocation && x.Value == "3");

        var stop = new HeuristicAdaptiveController(Bounds()).Decide([Sample(0, cost: 19m)], Initial());
        Assert.True(stop.StopRequested);
        Assert.Equal(ResourceCommandKind.StopForBudget, Assert.Single(stop.Commands).Kind);
    }

    [Fact]
    public void UninformativeCollisionsSelectFrozenAlternativeAndScopesCannotMerge()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new[]
        {
            Sample(0, informative: 0, uninformative: 2, proposed: ConfigB),
            Sample(1, informative: 0, uninformative: 2, proposed: ConfigB),
            Sample(2, informative: 0, uninformative: 2, proposed: ConfigB)
        };
        var decision = controller.Decide(history, Initial());
        Assert.True(decision.RequiresNewEpoch);
        Assert.Equal(ConfigB, decision.TargetConfigurationHash);

        var left = Scope("experiment-a", ConfigA);
        var right = Scope("experiment-b", ConfigB);
        Assert.False(EpochCompatibility.CanMerge(decision, left, right));
    }

    [Fact]
    public void DelayedTraceOrderIsCanonicalAndDuplicateMetricsAreRejectedBySettings()
    {
        var delayed = new[] { Sample(2), Sample(0), Sample(1) };
        var ordered = delayed.OrderBy(x => x.Sequence).ToArray();
        Assert.Equal(
            ControllerReplay.Run(delayed, Initial(), new StaticController()).ReplayHash,
            ControllerReplay.Run(ordered, Initial(), new StaticController()).ReplayHash);
    }

    [Fact]
    public void AdapterCarriesCompleteMeasuredSearchSignals()
    {
        var metrics = new DistinguishedSearchMetrics(1000, 10, 8, 1, 2, 3, 4, 5, 6,
            2, 500, .01, 5, 7, 8, 12.5, 1024, 2.5);
        var sample = ControllerMetricAdapter.FromSearch(1, "epoch-0", ConfigA, metrics, 4, 1, 1.25m, 20m);
        Assert.Equal(500, sample.StepsPerSecond);
        Assert.Equal(.01, sample.DistinguishedDensity);
        Assert.Equal(7, sample.QueueDepth);
        Assert.Equal(12.5, sample.StoreLatencyMilliseconds);
        Assert.Equal(5, sample.Restarts);
        Assert.Equal(6, sample.Failures);
    }

    [Fact]
    public void InvalidOrCrossEpochMetricsFailClosed()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => (Sample(0) with { QueueDepth = 11 }).Validate());
        var wrong = Sample(0) with { ConfigurationHash = ConfigB };
        Assert.Throws<InvalidOperationException>(() =>
            new HeuristicAdaptiveController(Bounds()).Decide([wrong], Initial()));
    }

    [Fact]
    public void RollbackIsExplicitAndAlsoCreatesBoundary()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new List<ControllerMetricSample> { Sample(0, queue: 9, latency: 90), Sample(1, queue: 9, latency: 90), Sample(2, queue: 9, latency: 90) };
        controller.Decide(history, Initial());
        history.Add(Sample(3, queue: 9, latency: 90));
        var changed = controller.Decide(history, Initial());
        var current = Initial() with { EpochId = changed.TargetEpochId, DistinguishedBits = 5, BatchSize = 32 };
        var rollback = controller.Rollback(10, current);
        Assert.True(rollback.RequiresNewEpoch);
        Assert.Contains(rollback.Commands, x => x.Kind == ResourceCommandKind.Rollback);
        Assert.Contains(rollback.Commands, x => x.Kind == ResourceCommandKind.SetDistinguishedBits && x.Value == "4");
    }

    [Fact]
    public void RestartPressureIsBoundedAndOutOfBoundsStateFailsClosed()
    {
        var controller = new HeuristicAdaptiveController(Bounds());
        var history = new[] { Sample(0) with { Restarts = 1 }, Sample(1) with { Restarts = 1 }, Sample(2) };
        var decision = controller.Decide(history, Initial());
        Assert.Contains(decision.Commands, x => x.Kind == ResourceCommandKind.SetRestartLimit && x.Value == "5");
        Assert.Throws<InvalidOperationException>(() => controller.Decide(history, Initial() with { WorkerCount = 99 }));
    }

    private static ControllerBounds Bounds() => new(MinimumSamples: 3, MovingWindow: 3, HysteresisWindows: 2,
        CooldownWindows: 1, MaximumWorkers: 8, MaximumQueueUtilization: .8, MaximumStoreLatencyMilliseconds: 50);

    private static ControllerParameters Initial() => new(4, 16, 4, 4, 4, ConfigA, "epoch-0", "experiment-0");

    private static ControllerMetricSample Sample(long sequence, long steps = 10_000, int dp = 625,
        int queue = 1, double latency = 5, int missing = 0, decimal cost = 1m,
        int informative = 0, int uninformative = 0, string? proposed = null) =>
        new(sequence, "epoch-0", ConfigA, steps, 1, dp, queue, 10, latency, 0,
            informative, uninformative, 1024 * 1024, 0, 4 - missing, missing, cost, 20m, proposed);

    private static DistinguishedPointScope Scope(string experiment, string hash) =>
        new(new(experiment), new("context-a"), new("curve-a"), new("subgroup-a"), new(hash));

    private static string Hash(char value) => "sha256:" + new string(value, 64);
}
