using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public class BoundedEpochPlanTests
{
    [Fact]
    public void DurableStoreReopensAndRejectsStaleWritersAndReset()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-rho-epoch-" + Guid.NewGuid().ToString("N"));
        try
        {
            var plan = Plan(); var decision = ScaleDown(plan);
            var first = new LocalEpochStateStore(directory, plan.CampaignId);
            first.Create(plan);
            Assert.True(first.TryApply(0, s => s.Receive(decision)));
            var restarted = new LocalEpochStateStore(directory, plan.CampaignId);
            Assert.Equal(1, restarted.Read().Revision);
            Assert.False(restarted.Read().State.MayAdmitWork);
            Assert.False(restarted.TryApply(0, _ => throw new InvalidOperationException("Stale reducer must not run")));
            Assert.True(restarted.TryApply(1, s => s.Receive(decision)));
            Assert.Equal(1, restarted.Read().Revision);
            Assert.True(restarted.TryApply(1, s => s.ActivateAfterClosure(true, 0, 0, 1000)));
            Assert.Equal(1, restarted.Read().State.Plan.Parameters.WorkerCount);
            Assert.Throws<InvalidOperationException>(() => restarted.Create(plan));
            Assert.Throws<InvalidDataException>(() => new LocalEpochStateStore(directory, "foreign").Read());
            Assert.Throws<InvalidDataException>(() => restarted.TryApply(2, s => s with { Plan = s.Plan with { MaximumTotalStarts = 2 } }));
            Assert.Equal(2, restarted.Read().Revision);
        }
        finally
        {
            // Only this test's uniquely owned flat directory.
            if (Directory.Exists(directory)) { foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory); }
        }
    }

    private static BoundedEpochPlan Plan(int workers = 2) => new("14B.epoch-plan.1", "campaign-test",
        new(3, 16, workers, 2, 3, "sha256:" + new string('a', 64), "epoch-initial", "experiment-test"), 2, 2, 3, 2000);

    private static ControllerDecision ScaleDown(BoundedEpochPlan plan)
    {
        var sample = new ControllerMetricSample(3, plan.Parameters.EpochId, plan.Parameters.ConfigurationHash,
            100, 1, 10, 0, 8, 1, 0, 0, 0, 1024, 0, 2, 0, .85m, 1m);
        return new HeuristicAdaptiveController(new(MinimumSamples: 1)).Decide([sample], plan.Parameters);
    }

    [Fact]
    public void ActualControllerDecisionDrainsThenTransitionsWithoutChangingHardLimits()
    {
        var plan = Plan(); var decision = ScaleDown(plan);
        var state = new EpochBoundaryState(plan).Receive(decision);
        Assert.False(state.MayAdmitWork);
        Assert.Equal(1, state.Pending!.Target.Parameters.WorkerCount);
        Assert.Throws<InvalidOperationException>(() => state.ActivateAfterClosure(false, 0, 0, 1000));
        Assert.Throws<InvalidOperationException>(() => state.ActivateAfterClosure(true, 1, 0, 1000));
        Assert.Throws<InvalidOperationException>(() => state.ActivateAfterClosure(true, 0, 1, 1000));
        var activated = state.ActivateAfterClosure(true, 0, 0, 1000);
        Assert.True(activated.MayAdmitWork);
        Assert.NotEqual(plan.Parameters.ExperimentId, activated.Plan.Parameters.ExperimentId);
        Assert.Equal(plan.MaximumTotalStarts, activated.Plan.MaximumTotalStarts);
        Assert.Equal(plan.DeadlineUnixSeconds, activated.Plan.DeadlineUnixSeconds);
        Assert.Equal(plan.LogicalPartitions, activated.Plan.LogicalPartitions);
    }

    [Fact]
    public void SerializedRestartAndDuplicateDecisionAreIdempotent()
    {
        var plan = Plan(); var decision = ScaleDown(plan);
        var state = new EpochBoundaryState(plan).Receive(decision);
        var restored = JsonSerializer.Deserialize<EpochBoundaryState>(JsonSerializer.Serialize(state))!;
        Assert.Equal(restored, restored.Receive(decision));
        var active = restored.ActivateAfterClosure(true, 0, 0, 1000);
        Assert.Equal(active, active.Receive(decision));
        Assert.Throws<InvalidDataException>(() => active.Receive(decision with { ReasonCode = "conflict" }));
        Assert.Throws<InvalidDataException>(() => active.Receive(decision with { Sequence = 2 }));
    }

    [Fact]
    public void OneAndTwoWorkersKeepIdenticalLogicalWalkAssignments()
    {
        var serial = Plan(1); var parallel = Plan(2);
        var walks = Enumerable.Range(0, 2).SelectMany(i => serial.WalkIndices(i, 511)).Order().ToArray();
        Assert.Equal(Enumerable.Range(0, 511), walks);
        Assert.Equal(walks, Enumerable.Range(0, 2).SelectMany(i => parallel.WalkIndices(i, 511)).Order());
        Assert.NotEqual(serial.PlanHash, parallel.PlanHash);
    }

    [Fact]
    public void ForgedIdentityCommandsLimitsAndDeadlineAreRejected()
    {
        var plan = Plan(); var d = ScaleDown(plan);
        Assert.Throws<InvalidDataException>(() => EpochDecisionBridge.Prepare(plan, d with { SourceEpochId = "foreign" }));
        Assert.Throws<InvalidDataException>(() => EpochDecisionBridge.Prepare(plan, d with { TargetExecutionProfileHash = plan.Parameters.ExecutionProfileHash }));
        Assert.Throws<InvalidDataException>(() => EpochDecisionBridge.Prepare(plan, d with { RequiresNewEpoch = false }));
        Assert.Throws<InvalidDataException>(() => (plan with { MaximumConcurrentWorkers = 3 }).Validate());
        Assert.Throws<InvalidDataException>(() => (plan with { MaximumTotalStarts = 99 }).Validate());
        Assert.Throws<InvalidOperationException>(() => new EpochBoundaryState(plan).Receive(d).ActivateAfterClosure(true, 0, 0, 2000));
        Assert.Throws<InvalidDataException>(() => new EpochBoundaryState(plan).Receive(d).Receive(d with { Sequence = 4 }));
    }

    [Fact]
    public void RealBudgetStopPreventsFurtherAdmissionWithoutForcingTaskDeletion()
    {
        var plan = Plan();
        var sample = new ControllerMetricSample(4, plan.Parameters.EpochId, plan.Parameters.ConfigurationHash,
            1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 2, 0, 1m, 1m);
        var decision = new HeuristicAdaptiveController(new()).Decide([sample], plan.Parameters);
        var state = new EpochBoundaryState(plan).Receive(decision);
        Assert.True(state.Stopped); Assert.False(state.MayAdmitWork); Assert.Null(state.Pending);
        Assert.Equal(plan, state.Plan); Assert.Equal(state, state.Receive(decision));
    }
}
