using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Parallel;
using AdaptiveRho.Walks;

namespace AdaptiveRho.DistributedTests;

public sealed class BoundedFloydContinuationTests
{
    [Fact]
    public async Task ActualDpDrainThenFloydUsesDurableSessionAndReceiptWithoutRedispatch()
    {
        var root = Path.Combine(Path.GetTempPath(), "adaptive-floyd-" + Guid.NewGuid().ToString("N"));
        var kernel = Kernel();
        var parameters = new ControllerParameters(16, 1, 1, 2, 3, kernel.Configuration.ConfigurationHash.Value, "floyd-epoch", "floyd-durable");
        var session = new LocalAdaptiveSessionStore(root, "floyd-durable");
        session.Create(AdaptiveCampaignSession.Create(new("14B.epoch-plan.2", "floyd-durable", parameters, 1, 1, 1, 2000),
            new(MaximumWorkers: 1), 1000, 100));
        AdaptiveSessionCommand Command(string operation)
        {
            var s = session.Read();
            return new("r-" + s.Revision, s.Revision, operation, s.Campaign.Boundary.Plan.PlanHash, 1000);
        }
        session.Apply(Command("reserve") with { Token = "dp", Partition = 0 });
        session.Apply(Command("attach") with { Token = "dp", Fence = 1, TaskId = "local/dp" });
        var config = kernel.Configuration;
        var scope = new DistinguishedPointScope(new("floyd-durable"), config.ContextId, config.CurveId, config.SubgroupId, config.ConfigurationHash);
        var points = new InMemoryDistinguishedPointStore(kernel.Subgroup, kernel.Target);
        var dp = await new ParallelDistinguishedSearchEngine(kernel, scope,
            new(1, 2, 16, 1, 1, 2, TimeSpan.FromSeconds(1), 1), points).RunAsync();
        session.Apply(Command("result") with { Token = "dp", Fence = 1, Succeeded = true, ArtifactHash = ControllerIdentity.Hash(dp.LogicalSignature) });
        session.Apply(Command("stopped") with { Token = "dp", Fence = 1, TaskId = "local/dp", ExitCode = 0 });
        session.Apply(Command("close") with { Succeeded = true, Reason = "bounded-dp-drained" });
        var frozen = ControllerIdentity.Hash(JsonSerializer.Serialize(session.Read()));
        var journal = Path.Combine(root, "continuation");
        var first = LocalDrainedFloydRunner.Run(session, frozen, journal, kernel, kernel.CreateState(2, 1), 300, TimeSpan.FromSeconds(2), () => points.AcceptedDiscreteLog, 1000);
        Assert.Equal(new BigInteger(23), first.DiscreteLog);
        var steps = kernel.NativeMetrics!.Steps;
        var second = LocalDrainedFloydRunner.Run(session, frozen, journal, kernel, kernel.CreateState(2, 1), 300, TimeSpan.FromSeconds(2), () => throw new InvalidOperationException("Must not rerun"), 1000);
        Assert.Equal(first, second);
        Assert.Equal(steps, kernel.NativeMetrics!.Steps);
        Assert.Throws<InvalidDataException>(() => LocalDrainedFloydRunner.Run(session, frozen, journal, kernel,
            kernel.CreateState(3, 1), 300, TimeSpan.FromSeconds(2), () => null, 1000));
        // Persisted intent without ACK: no additional bounded search is dispatched.
        var interrupted = Path.Combine(root, "interrupted"); Directory.CreateDirectory(interrupted);
        File.Copy(Path.Combine(journal, "floyd-intent.json"), Path.Combine(interrupted, "floyd-intent.json"));
        Assert.Throws<InvalidOperationException>(() => LocalDrainedFloydRunner.Run(session, frozen, interrupted, kernel,
            kernel.CreateState(2, 1), 300, TimeSpan.FromSeconds(2), () => null, 1000));
    }

    private static RAddingWalkKernel Kernel(bool nonbacktracking = false)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var increments = Enumerable.Range(1, 8).Select(i => new WalkIncrement(i, i*i % 59,
            curve.Multiply(group.Generator, i + 23*(i*i % 59))));
        var config = WalkConfiguration.Create(new("floyd-candidate"), new("floyd-context"), new("floyd-curve"), new("floyd-group"),
            WalkPartition.Sha256PointModR, WalkArithmeticMode.NativeJacobianV2, 7619, increments, null,
            new(NonBacktracking: nonbacktracking), new(512, 12));
        return new(group, curve.Multiply(group.Generator, 23), config);
    }

    private static FloydDrainBoundary Boundary(RAddingWalkKernel kernel) =>
        new("epoch-floyd", kernel.Configuration.ConfigurationHash.Value, "sha256:" + new string('a', 64), 0, 0, true);

    [Fact]
    public void BoundedReplayHasSameLogicalOutcomeAndVerifiedSolution()
    {
        var kernel = Kernel();
        var start = kernel.CreateState(2, 1);
        var first = BoundedFloydContinuation.Run(kernel, Boundary(kernel), start, 300, TimeSpan.FromSeconds(2), () => null);
        var persisted = new WalkState(start.Point, start.A, start.B, start.LastIncrementIndex);
        var second = BoundedFloydContinuation.Run(kernel, Boundary(kernel), persisted, 300, TimeSpan.FromSeconds(2), () => null);
        Assert.Equal(first.Status, second.Status);
        Assert.Equal(first.GroupOperations, second.GroupOperations);
        Assert.Equal(first.DiscreteLog, second.DiscreteLog);
        Assert.InRange(first.GroupOperations, 3, 300);
        Assert.Equal(BoundedFloydStatus.Solved, first.Status);
        Assert.Equal(new BigInteger(23), first.DiscreteLog);
    }

    [Fact]
    public void DrainBoundaryPeerResultAndCancellationFailClosed()
    {
        var kernel = Kernel();
        var boundary = Boundary(kernel);
        var start = kernel.CreateState(2, 1);
        Assert.Throws<InvalidDataException>(() => BoundedFloydContinuation.Run(kernel, boundary with { ActiveWorkers = 1 },
            start, 30, TimeSpan.FromSeconds(1), () => null));
        Assert.Throws<InvalidDataException>(() => BoundedFloydContinuation.Run(kernel, boundary,
            start, 30, TimeSpan.FromSeconds(1), () => 24));
        var peer = BoundedFloydContinuation.Run(kernel, boundary, start, 30, TimeSpan.FromSeconds(1), () => 23);
        Assert.Equal(BoundedFloydStatus.PeerSolved, peer.Status);
        Assert.Equal(0, peer.GroupOperations);
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        Assert.Throws<OperationCanceledException>(() => BoundedFloydContinuation.Run(kernel, boundary, start, 30,
            TimeSpan.FromSeconds(1), () => null, cancellation.Token));
        var stateful = Kernel(true);
        Assert.Throws<NotSupportedException>(() => BoundedFloydContinuation.Run(stateful, Boundary(stateful),
            stateful.CreateState(2, 1), 30, TimeSpan.FromSeconds(1), () => null));
    }

    [Fact]
    public void PressurePolicyIsOffByDefaultAndRequiresCompleteSameEpochWindow()
    {
        var hash = Kernel().Configuration.ConfigurationHash.Value;
        var samples = Enumerable.Range(0, 3).Select(i => new ControllerMetricSample(i, "epoch-0", hash,
            100, 1, 8, 99, 100, 200, 0, 0, 0, 1024, 0, 1, 0, .1m, 1m, ObservationComplete: true)).ToArray();
        Assert.False(new FloydSwitchPolicy().RequestsDrain(samples));
        var policy = new FloydSwitchPolicy(Enabled: true);
        Assert.True(policy.RequestsDrain(samples));
        Assert.False(policy.RequestsDrain(samples.Select(s => s with { ObservationComplete = null }).ToArray()));
        Assert.False(policy.RequestsDrain(samples.Select(s => s with { EstimatedCostUsd = 1m }).ToArray()));
        Assert.False(policy.RequestsDrain(samples.Reverse().ToArray()));
    }
}
