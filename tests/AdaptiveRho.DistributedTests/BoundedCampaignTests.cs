using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class BoundedCampaignTests
{
    private static BoundedCampaignState Campaign(int workers = 2, int partitions = 2, long reserve = 300) =>
        BoundedCampaignState.Create(new("14B.epoch-plan.1", "campaign-ledger",
            new(3, 16, workers, 2, 3, "sha256:" + new string('a', 64), "epoch-first", "experiment-test"),
            partitions, 2, 3, 2000), reserve, 100);

    private static BoundedCampaignState Reserve(BoundedCampaignState s, string token, int partition) =>
        s.Reserve(token, s.Boundary.Plan.PlanHash, partition, 1000);

    private static BoundedCampaignState Finish(BoundedCampaignState s, string token, int fence = 1) =>
        s.RecordOutcome(token, fence, PartitionOutcome.Succeeded).ObserveTaskStopped(token, fence);

    private static ControllerDecision Decision(BoundedCampaignState state, long sequence = 3)
    {
        var p = state.Boundary.Plan.Parameters;
        return new HeuristicAdaptiveController(new(MinimumSamples: 1)).Decide([
            new(sequence, p.EpochId, p.ConfigurationHash, 100, 1, 10, 0, 8, 1, 0, 0, 0, 1024, 0, p.WorkerCount, 0, .85m, 1m)
        ], p);
    }

    [Fact]
    public void SequentialAndConcurrentSchedulingCoverTheSameLogicalWork()
    {
        static int[] Run(int workers)
        {
            var state = Campaign(workers); var plan = state.Boundary.Plan;
            state = Reserve(state, "first", 0);
            if (workers == 1)
            {
                Assert.Throws<InvalidOperationException>(() => Reserve(state, "second", 1));
                state = Finish(state, "first");
            }
            state = Reserve(state, "second", 1);
            Assert.Equal(workers, state.ActiveReservations);
            state = Finish(Finish(state, "first"), "second").CloseCurrentEpoch(true, "verified-results");
            Assert.Equal(200, state.ReservedMicroUsd); Assert.Equal(0, state.ActiveReservations);
            return state.Starts.SelectMany(s => plan.WalkIndices(s.Partition, 127)).Order().ToArray();
        }
        Assert.Equal(Enumerable.Range(0, 127), Run(1)); Assert.Equal(Run(1), Run(2));
    }

    [Fact]
    public void UnknownLaunchAndStoppedWithoutResultNeverPermitDuplicatePartition()
    {
        var state = Reserve(Campaign(), "first", 0);
        Assert.Equal(state, Reserve(state, "first", 0));
        Assert.Throws<InvalidDataException>(() => Reserve(state, "first", 1));
        Assert.Throws<InvalidOperationException>(() => Reserve(state, "retry", 0));
        state = state.ObserveTaskStopped("first", 1);
        Assert.Throws<InvalidOperationException>(() => Reserve(state, "retry", 0));
        state = state.RecordOutcome("first", 1, PartitionOutcome.Failed);
        state = Reserve(state, "retry", 0);
        Assert.Equal(2, state.Starts[1].Fence); Assert.Equal(200, state.ReservedMicroUsd);
        Assert.Throws<InvalidDataException>(() => state.RecordOutcome("retry", 1, PartitionOutcome.Succeeded));
        Assert.Throws<InvalidDataException>(() => state.RecordOutcome("first", 1, PartitionOutcome.Succeeded));
        Assert.Equal(state, state.ObserveTaskStopped("first", 1));
    }

    [Fact]
    public void ResultDoesNotReleaseCapacityUntilTaskActuallyStops()
    {
        var state = Reserve(Campaign(1), "first", 0).RecordOutcome("first", 1, PartitionOutcome.Succeeded);
        Assert.Equal(1, state.ActiveReservations);
        Assert.Throws<InvalidOperationException>(() => Reserve(state, "second", 1));
        Assert.Throws<InvalidOperationException>(() => state.CloseCurrentEpoch(true, "not-stopped"));
        state = state.ObserveTaskStopped("first", 1);
        Assert.Throws<InvalidOperationException>(() => state.CloseCurrentEpoch(true, "missing-partition"));
        Assert.Equal(1, Reserve(state, "second", 1).ActiveReservations);
    }

    [Fact]
    public void ActualDecisionAndEpochTransitionRetainAllChargesAndStartHistory()
    {
        var state = Finish(Reserve(Campaign(1, 1), "first", 0), "first");
        var oldHash = state.Boundary.Plan.PlanHash; var d = Decision(state);
        state = state.Receive(d);
        Assert.Throws<InvalidOperationException>(() => Reserve(state, "pending", 0));
        Assert.Throws<InvalidOperationException>(() => state.ActivatePendingEpoch(1000));
        state = state.CloseCurrentEpoch(true, "verified").ActivatePendingEpoch(1000);
        Assert.Equal(100, state.ReservedMicroUsd); Assert.Single(state.Starts);
        Assert.NotEqual(oldHash, state.Boundary.Plan.PlanHash);
        Assert.Equal(state, state.Reserve("first", oldHash, 0, 9999));
        Assert.Throws<InvalidDataException>(() => state.Reserve("old-plan", oldHash, 0, 1000));
        state = Reserve(state, "second-epoch", 0);
        var restored = JsonSerializer.Deserialize<BoundedCampaignState>(JsonSerializer.Serialize(state))!.Validate();
        Assert.Equal(200, restored.ReservedMicroUsd); Assert.Equal(2, restored.Starts.Length);
        Assert.Equal(restored.Boundary, restored.Receive(d).Boundary);
    }

    [Fact]
    public void TwoPartitionEpochCannotResetThreeStartEnvelope()
    {
        var state = Finish(Finish(Reserve(Reserve(Campaign(), "a", 0), "b", 1), "a"), "b");
        state = state.Receive(Decision(state)).CloseCurrentEpoch(true, "verified");
        Assert.Throws<InvalidOperationException>(() => state.ActivatePendingEpoch(1000));
        Assert.Equal(2, state.Starts.Length); Assert.Equal(200, state.ReservedMicroUsd);
    }

    [Fact]
    public void BudgetDeadlineAndTotalStartsRemainHardBounds()
    {
        var limited = Finish(Reserve(Campaign(1, 1, 100), "a", 0), "a");
        limited = limited.Receive(Decision(limited)).CloseCurrentEpoch(true, "verified");
        Assert.Throws<InvalidOperationException>(() => limited.ActivatePendingEpoch(1000));
        var fresh = Campaign();
        Assert.Throws<InvalidOperationException>(() => fresh.Reserve("late", fresh.Boundary.Plan.PlanHash, 0, 2000));
        for (var i = 1; i <= 3; i++)
            fresh = Reserve(fresh, "attempt-" + i, 0).RecordOutcome("attempt-" + i, i, PartitionOutcome.Failed)
                .ObserveTaskStopped("attempt-" + i, i);
        Assert.Throws<InvalidOperationException>(() => Reserve(fresh, "fourth", 0));
        Assert.Equal(300, fresh.ReservedMicroUsd);
    }

    [Fact]
    public void AbortedClosureIsExplicitAndNeverPretendsMissingWorkSucceeded()
    {
        var state = Campaign().Receive(Decision(Campaign()));
        Assert.Throws<InvalidOperationException>(() => state.CloseCurrentEpoch(true, "empty"));
        state = state.CloseCurrentEpoch(false, "operator-aborted-before-dispatch").ActivatePendingEpoch(1000);
        Assert.False(state.Closures[0].Completed); Assert.Empty(state.Starts);
    }

    [Fact]
    public void PersistedEpochActivationCannotResetHistoryOrBypassClosure()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-rho-epoch-ledger-" + Guid.NewGuid().ToString("N"));
        try
        {
            var initial = Campaign(1, 1);
            var store = new LocalCampaignStateStore(directory, initial.Boundary.Plan.CampaignId);
            store.Create(initial);
            Assert.True(store.TryApply(0, s => Reserve(s, "first", 0)));
            Assert.True(store.TryApply(1, s => Finish(s, "first")));
            var decision = Decision(store.Read().State);
            Assert.True(store.TryApply(2, s => s.Receive(decision)));
            Assert.Throws<InvalidDataException>(() => store.TryApply(3, s => s with
            { Boundary = s.Boundary with { Plan = s.Boundary.Pending!.Target, Pending = null } }));
            Assert.True(store.TryApply(3, s => s.CloseCurrentEpoch(true, "verified")));
            var restarted = new LocalCampaignStateStore(directory, initial.Boundary.Plan.CampaignId);
            Assert.True(restarted.TryApply(4, s => s.ActivatePendingEpoch(1000)));
            Assert.True(restarted.TryApply(5, s => Reserve(s, "next-epoch", 0)));
            Assert.Equal(200, restarted.Read().State.ReservedMicroUsd);
            Assert.Equal(2, restarted.Read().State.Starts.Length);
            Assert.Single(restarted.Read().State.Closures);
            Assert.True(restarted.TryApply(6, s => s.Receive(decision)));
            Assert.Equal(6, restarted.Read().Revision);
        }
        finally
        {
            if (Directory.Exists(directory)) { foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory); }
        }
    }

    [Fact]
    public async Task RealFileLockCasAndLostCommitResponsePreventDoubleDebit()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-rho-campaign-" + Guid.NewGuid().ToString("N"));
        try
        {
            var initial = Campaign();
            var first = new LocalCampaignStateStore(directory, initial.Boundary.Plan.CampaignId);
            first.Create(initial);
            using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
            var writer = Task.Run(() => first.TryApply(0, s =>
            {
                entered.Set();
                if (!release.Wait(TimeSpan.FromSeconds(10))) throw new TimeoutException("Test barrier timed out.");
                return Reserve(s, "first", 0);
            }));
            try
            {
                Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));
                var competing = new LocalCampaignStateStore(directory, initial.Boundary.Plan.CampaignId);
                Assert.Throws<IOException>(() => competing.TryApply(0, s => Reserve(s, "duplicate", 0)));
            }
            finally { release.Set(); }
            Assert.True(await writer);
            // The caller lost the commit response: reopen, then replay the same token.
            var resumed = new LocalCampaignStateStore(directory, initial.Boundary.Plan.CampaignId);
            Assert.False(resumed.TryApply(0, _ => throw new InvalidOperationException("Must not execute stale reducer.")));
            Assert.True(resumed.TryApply(1, s => Reserve(s, "first", 0)));
            Assert.Equal(1, resumed.Read().Revision); Assert.Equal(100, resumed.Read().State.ReservedMicroUsd);
            Assert.Throws<InvalidDataException>(() => resumed.TryApply(1, _ => initial));
            Assert.Throws<InvalidDataException>(() => resumed.TryApply(1, s => s with { MaximumReservedMicroUsd = 999 }));
            Assert.Throws<InvalidOperationException>(() => resumed.Create(initial));
            Assert.Throws<InvalidDataException>(() => new LocalCampaignStateStore(directory, "foreign").Read());
        }
        finally
        {
            // Only this test's uniquely owned flat temporary directory.
            if (Directory.Exists(directory)) { foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory); }
        }
    }
}
