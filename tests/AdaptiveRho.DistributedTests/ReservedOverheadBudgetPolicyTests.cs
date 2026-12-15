using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class ReservedOverheadBudgetPolicyTests
{
    private static readonly string Hash = "sha256:" + new string('a', 64);
    private static ReservedOverheadBudgetPolicy Policy(long fixedCost = 135324, long maximum = 167000) =>
        new("14B.reserved-overhead-policy.1", fixedCost, maximum, Hash);
    private static ControllerBounds Bounds(ReservedOverheadBudgetPolicy? policy) =>
        new(MaximumWorkers: 2, MinimumSamples: 3, MovingWindow: 3, ReservedOverheadPolicy: policy);
    private static ControllerParameters Parameters => new(3, 16, 1, 2, 3, Hash, "initial", "local");
    private static ControllerMetricSample Metric(long sequence, decimal cost, decimal budget = .167m, long steps = 800) =>
        new(sequence, "initial", Hash, steps, 10, (int)(steps / 8), 0, 100, 10,
            0, 0, 0, 1000, 0, 0, 0, cost, budget);
    private static AdaptiveCampaignSession Session(ReservedOverheadBudgetPolicy? policy) =>
        AdaptiveCampaignSession.Create(new("14B.epoch-plan.2", "local-budget", Parameters, 2, 2, 8, 2000),
            Bounds(policy), 167000, 2700);
    private static AdaptiveSessionCommand Command(AdaptiveCampaignSession s, ControllerMetricSample sample) =>
        new("metric-" + s.Revision, s.Revision, "metrics", s.Campaign.Boundary.Plan.PlanHash, 1000 + s.Revision,
            Sample: sample, ExecutionProfileHash: Parameters.ExecutionProfileHash);

    [Fact]
    public void SameOperatingEstimateScalesOnlyWithExplicitOptIn()
    {
        var samples = new[] { Metric(0, .140322m), Metric(1, .141471m), Metric(2, .142620m, steps: 80) };
        var legacy = new HeuristicAdaptiveController(Bounds(null)).Decide(samples, Parameters);
        var repaired = new HeuristicAdaptiveController(Bounds(Policy())).Decide(samples, Parameters);
        Assert.Equal("budget_scale_down", legacy.ReasonCode);
        Assert.Equal("sudden_slowdown", repaired.ReasonCode);
        Assert.Contains(repaired.Commands, c => c.Kind == ResourceCommandKind.SetWorkerCount && c.Value == "2");
        Assert.Equal(.140322m, samples[0].EstimatedCostUsd); // No discounted metric or fake invoice.
        Assert.Equal(.004998m / .031676m, Policy().ScaleDownFraction(samples[0]));
    }

    [Theory]
    [InlineData(158650)]
    [InlineData(167000)]
    [InlineData(200000)]
    public void FullNinetyFivePercentStopWinsEvenBeforeEnoughSamples(long microUsd)
    {
        var decision = new HeuristicAdaptiveController(Bounds(Policy())).Decide([Metric(0, microUsd / 1_000_000m)], Parameters);
        Assert.True(decision.StopRequested);
        Assert.Equal("budget_stop", decision.ReasonCode);
    }

    [Fact]
    public void SoftEightyPercentUsesVariableFractionAndPreservesThreshold()
    {
        // With a smaller fixed allowance soft80 precedes hard95. With the
        // operating allowance81%, hard95 correctly takes precedence instead.
        var bounds = Bounds(Policy(20000, 100000));
        var at = new HeuristicAdaptiveController(bounds).Decide(
            [Metric(0, .083m, .1m), Metric(1, .083m, .1m), Metric(2, .084m, .1m, 80)], Parameters);
        var below = new HeuristicAdaptiveController(bounds).Decide(
            [Metric(0, .083m, .1m), Metric(1, .083m, .1m), Metric(2, .083999m, .1m, 80)], Parameters);
        Assert.Equal("budget_scale_down", at.ReasonCode);
        Assert.Equal("sudden_slowdown", below.ReasonCode);
    }

    [Theory]
    [InlineData(-1, 167000)]
    [InlineData(167000, 167000)]
    [InlineData(170000, 167000)]
    [InlineData(0, 0)]
    [InlineData(0, 1000001)]
    public void InvalidReservesAreRejected(long fixedCost, long maximum) =>
        Assert.Throws<InvalidDataException>(() => Bounds(Policy(fixedCost, maximum)).Validate());

    [Fact]
    public void VersionEvidenceAndMismatchedOrDiscountedMetricsAreRejected()
    {
        Assert.Throws<InvalidDataException>(() => (Policy() with { SchemaVersion = "future" }).Validate());
        Assert.Throws<InvalidDataException>(() => (Policy() with { EvidenceHash = Hash + "\n" }).Validate());
        Assert.Throws<InvalidDataException>(() => Policy().ScaleDownFraction(Metric(0, .135323m)));
        Assert.Throws<InvalidDataException>(() => Policy().ScaleDownFraction(Metric(0, .14m, .2m)));
        Assert.Throws<InvalidDataException>(() => Session(Policy(100, 168000)));
    }

    [Fact]
    public void ColdRestoreBindsPolicyAndNeverRefundsOrAcceptsCostRegression()
    {
        var s = Session(Policy()); var command = Command(s, Metric(0, .14m));
        s = s.Apply(command).State;
        var canonical = JsonSerializer.Serialize(s);
        s = JsonSerializer.Deserialize<AdaptiveCampaignSession>(canonical)!.Validate();
        Assert.Equal(canonical, JsonSerializer.Serialize(s));
        Assert.True(s.Apply(command).Replayed);
        Assert.Throws<InvalidDataException>(() => s.Apply(command with { Sample = Metric(0, .141m) }));
        Assert.Throws<InvalidDataException>(() => s.Apply(Command(s, Metric(1, .139m))));
        Assert.Throws<InvalidDataException>(() => (s with { Bounds = Bounds(Policy(100)) }).Validate());
        Assert.Throws<InvalidDataException>(() => (s with { LastEstimatedCostUsd = .1m }).Validate());
        Assert.Equal(.14m, s.LastEstimatedCostUsd);
    }

    [Fact]
    public void WorkerMetricCannotSupplyOrOverridePolicy()
    {
        var s = Session(Policy());
        var json = JsonSerializer.Serialize(new { SchemaVersion = "14B.adaptive-request.1", Action = "apply", State = s, Command = Command(s, Metric(0, .14m)) });
        json = json.Replace("\"BudgetLimitUsd\":0.167", "\"ReservedOverheadPolicy\":{},\"BudgetLimitUsd\":0.167");
        Assert.Throws<JsonException>(() => AdaptiveSessionProtocol.Process(json));
    }

    [Fact]
    public void OmittedPolicyKeepsLegacyBoundsAndMemoryHashBytes()
    {
        var s = Session(null);
        var bytes = JsonSerializer.Serialize(s.Bounds);
        Assert.DoesNotContain("ReservedOverhead", bytes);
        var normalized = bytes.Replace("0.80", "0.8");
        Assert.Equal(ControllerIdentity.Hash(normalized), s.Memory.BoundsHash);
        Assert.DoesNotContain("ReservedOverhead", JsonSerializer.Serialize(s));
    }
}
