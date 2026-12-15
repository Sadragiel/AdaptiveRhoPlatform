using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class AdaptiveCampaignSessionTests
{
    [Fact]
    public void FailedToStartUsesExplicitStopCodeWithoutFabricatingContainerExit()
    {
        var s = Fresh();
        s = s.Apply(Command(s, "reserve") with { Token = "not-started", Partition = 0 }).State;
        s = s.Apply(Command(s, "attach") with { Token = "not-started", Fence = 1, TaskId = "task/not-started" }).State;
        var stopped = Command(s, "stopped") with { Token = "not-started", Fence = 1, TaskId = "task/not-started", StopCode = "TaskFailedToStart" };
        Assert.Throws<InvalidDataException>(() => s.Apply(stopped with { ExitCode = 1 }));
        Assert.Throws<InvalidDataException>(() => s.Apply(stopped with { StopCode = "Unknown" }));
        s = s.Apply(stopped).State;
        Assert.Equal(PartitionOutcome.Failed, s.Campaign.Starts[0].Outcome);
        Assert.Equal(0, s.Campaign.ActiveReservations); Assert.Equal(100, s.Campaign.ReservedMicroUsd);
        Assert.True(s.Apply(stopped).Replayed);
    }

    internal static AdaptiveCampaignSession Fresh(int workers = 2, int starts = 10, long budget = 1000) =>
        AdaptiveCampaignSession.Create(new("14B.epoch-plan.2", "adaptive-local",
            new(3, 16, workers, 2, 3, Hash('a'), "initial", "adaptive-test"), 2, 2, starts, 2000),
            new(MaximumWorkers: 2, MinimumSamples: 1, MovingWindow: 2, CooldownWindows: 0), budget, 100);
    internal static string Hash(char c) => "sha256:" + new string(c, 64);
    internal static AdaptiveSessionCommand Command(AdaptiveCampaignSession s, string op) =>
        new("request-" + s.Revision, s.Revision, op, s.Campaign.Boundary.Plan.PlanHash, 1000);
    internal static ControllerMetricSample Metric(AdaptiveCampaignSession s, long seq, long steps = 800, int failures = 0) =>
        new(seq, s.Campaign.Boundary.Plan.Parameters.EpochId, s.Campaign.Boundary.Plan.Parameters.ConfigurationHash,
            steps, 1, (int)(steps / 8), 0, 8, 1, 0, 0, 0, 1024, failures, s.Campaign.ActiveReservations, 0,
            0, s.Campaign.MaximumReservedMicroUsd / 1_000_000m);
    internal static AdaptiveSessionTransition Metrics(AdaptiveCampaignSession s, ControllerMetricSample sample) =>
        s.Apply(Command(s, "metrics") with { Sample = sample, ExecutionProfileHash = s.Campaign.Boundary.Plan.Parameters.ExecutionProfileHash });
    internal static AdaptiveCampaignSession Reserve(AdaptiveCampaignSession s, string token, int partition) =>
        s.Apply(Command(s, "reserve") with { Token = token, Partition = partition }).State;
    internal static AdaptiveCampaignSession Attach(AdaptiveCampaignSession s, string token, int fence = 1) =>
        s.Apply(Command(s, "attach") with { Token = token, Fence = fence, TaskId = "local/" + token }).State;
    internal static AdaptiveCampaignSession Finish(AdaptiveCampaignSession s, string token, int fence = 1)
    {
        s = s.Apply(Command(s, "result") with { Token = token, Fence = fence, Succeeded = true, ArtifactHash = Hash('b') }).State;
        return s.Apply(Command(s, "stopped") with { Token = token, Fence = fence, TaskId = "local/" + token, ExitCode = 0 }).State;
    }
    internal static AdaptiveCampaignSession Close(AdaptiveCampaignSession s, bool completed = true) =>
        s.Apply(Command(s, "close") with { Succeeded = completed, Reason = completed ? "verified" : "aborted" }).State;

    [Fact]
    public void MemorySurvivesColdRestartAndRejectsDifferentBounds()
    {
        var bounds = new ControllerBounds(MaximumWorkers: 2);
        var p = Fresh().Campaign.Boundary.Plan.Parameters;
        var samples = Enumerable.Range(0, 3).Select(i => Metric(Fresh(), i) with { QueueDepth = 8, StoreLatencyMilliseconds = 100 }).ToList();
        var controller = new HeuristicAdaptiveController(bounds);
        Assert.False(controller.Decide(samples, p).RequiresNewEpoch);
        var memory = JsonSerializer.Deserialize<HeuristicControllerMemory>(JsonSerializer.Serialize(controller.CaptureMemory()))!;
        Assert.Equal(1, memory.PressureWindows);
        var restored = HeuristicAdaptiveController.Restore(bounds, memory);
        samples.Add(samples[^1] with { Sequence = 3 });
        Assert.Equal(JsonSerializer.Serialize(controller.Decide(samples, p)), JsonSerializer.Serialize(restored.Decide(samples, p)));
        Assert.Throws<InvalidDataException>(() => HeuristicAdaptiveController.Restore(bounds with { MaximumWorkers = 8 }, memory));
        Assert.Equal(memory, HeuristicAdaptiveController.Restore(bounds with { BudgetScaleDownFraction = .8m }, memory).CaptureMemory());
    }

    [Fact]
    public void ActualControllerScalesTwoOneTwoWithoutResettingCampaign()
    {
        var s = Fresh();
        for (var p = 0; p < 2; p++) s = Finish(Attach(Reserve(s, "initial-" + p, p), "initial-" + p), "initial-" + p);
        var initialHash = s.Campaign.Boundary.Plan.PlanHash;
        s = Close(s);
        // Explicit deterministic failure trace; this is a policy test, not measured cloud telemetry.
        var down = Metrics(s, Metric(s, 0, failures: 1));
        Assert.Equal("worker_failure", down.Decision!.ReasonCode);
        s = down.State;
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "blocked-pending", 0));
        s = s.Apply(Command(s, "activate")).State;
        Assert.Equal(1, s.Campaign.Boundary.Plan.Parameters.WorkerCount);
        Assert.Equal(200, s.Campaign.ReservedMicroUsd);
        Assert.Empty(s.Window);
        for (var p = 0; p < 2; p++) s = Finish(Attach(Reserve(s, "second-" + p, p), "second-" + p), "second-" + p);
        s = Close(s);
        s = Metrics(s, Metric(s, 1, steps: 800)).State;
        var up = Metrics(s, Metric(s, 2, steps: 160));
        Assert.Equal("sudden_slowdown", up.Decision!.ReasonCode);
        s = up.State.Apply(Command(up.State, "activate")).State;
        Assert.Equal(2, s.Campaign.Boundary.Plan.Parameters.WorkerCount);
        Assert.Equal(4, s.Campaign.Starts.Length); Assert.Equal(400, s.Campaign.ReservedMicroUsd);
        Assert.NotEqual(initialHash, s.Campaign.Boundary.Plan.PlanHash);
        Assert.Equal(2, s.Campaign.Closures.Length);
        s = Reserve(Reserve(s, "third-a", 0), "third-b", 1);
        Assert.Equal(2, s.Campaign.ActiveReservations);
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "third-c", 0));
    }

    [Fact]
    public void ReplacementRequiresStoppedFailureAndFencesOutLateSuccess()
    {
        var s = Attach(Reserve(Fresh(1), "first", 0), "first");
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "replacement", 0));
        s = s.Apply(Command(s, "stopped") with { Token = "first", Fence = 1, TaskId = "local/first", ExitCode = 137 }).State;
        Assert.Equal(PartitionOutcome.Failed, s.Campaign.Starts[0].Outcome);
        s = Reserve(s, "replacement", 0);
        Assert.Equal(2, s.Campaign.Starts[^1].Fence);
        Assert.Equal(200, s.Campaign.ReservedMicroUsd);
        Assert.Throws<InvalidDataException>(() => s.Apply(Command(s, "result") with
        { Token = "first", Fence = 1, Succeeded = true, ArtifactHash = Hash('c') }));
        Assert.Throws<InvalidDataException>(() => s.Apply(Command(s, "attach") with
        { Token = "replacement", Fence = 1, TaskId = "local/replacement" }));
        s = Finish(Attach(s, "replacement", 2), "replacement", 2);
        s = Finish(Attach(Reserve(s, "other", 1), "other"), "other");
        s = Close(s);
        Assert.True(s.Campaign.Closures[0].Completed);
        Assert.Equal(3, s.Results.Length); Assert.Equal(0, s.Campaign.ActiveReservations);
    }

    [Fact]
    public void ResultOrStoppedAloneNeverReleasesUnresolvedWork()
    {
        var s = Attach(Reserve(Fresh(1), "first", 0), "first");
        var stopped = s.Apply(Command(s, "stopped") with { Token = "first", Fence = 1, TaskId = "local/first", ExitCode = 0 }).State;
        Assert.Throws<InvalidOperationException>(() => Reserve(stopped, "retry", 0));
        Assert.Throws<InvalidOperationException>(() => Close(stopped, false));
        var result = s.Apply(Command(s, "result") with { Token = "first", Fence = 1, Succeeded = true, ArtifactHash = Hash('b') }).State;
        Assert.Equal(1, result.Campaign.ActiveReservations);
        Assert.Throws<InvalidOperationException>(() => Reserve(result, "other", 1));
        Assert.Throws<InvalidDataException>(() => result.Apply(Command(result, "stopped") with
        { Token = "first", Fence = 1, TaskId = "local/first", ExitCode = 1 }));
    }

    [Fact]
    public void ExactReplayAfterRestartReturnsNoDispatchEffectAndConflictsFail()
    {
        var s = Fresh(); var c = Command(s, "reserve") with { Token = "first", Partition = 0 };
        var transition = s.Apply(c); Assert.NotNull(transition.NewReservation);
        s = JsonSerializer.Deserialize<AdaptiveCampaignSession>(JsonSerializer.Serialize(transition.State))!.Validate();
        var replay = s.Apply(c); Assert.True(replay.Replayed); Assert.Null(replay.NewReservation); Assert.Equal(1, replay.State.Revision);
        Assert.Throws<InvalidDataException>(() => s.Apply(c with { Partition = 1 }));
        Assert.Throws<InvalidOperationException>(() => s.Apply(c with { RequestId = "new-id" }));
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "first", 0));
    }

    [Fact]
    public void BudgetStopCancellationDeadlineAndStaleMetricsFailClosed()
    {
        var s = Fresh();
        s = Metrics(s, Metric(s, 0) with { EstimatedCostUsd = .00095m }).State;
        Assert.True(s.Campaign.Boundary.Stopped);
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "after-stop", 0));
        s = Fresh().Apply(Command(Fresh(), "cancel") with { Reason = "user-stop" }).State;
        Assert.Throws<InvalidOperationException>(() => Reserve(s, "after-cancel", 0));
        s = Fresh();
        Assert.Throws<InvalidOperationException>(() => s.Apply(Command(s, "reserve") with { Token = "late", Partition = 0, NowUnixSeconds = 2000 }));
        Assert.Throws<InvalidDataException>(() => Metrics(s, Metric(s, 0) with { ConfigurationHash = Hash('c') }));
        Assert.Throws<InvalidDataException>(() => Metrics(s, Metric(s, 0) with { ActiveWorkers = 1 }));
        Assert.Throws<InvalidDataException>(() => Metrics(s, Metric(s, 0) with { ProposedConfigurationHash = Hash('c') }));
        s = Metrics(s, Metric(s, 1)).State;
        Assert.Throws<InvalidDataException>(() => Metrics(s, Metric(s, 1)));
        Assert.Throws<InvalidDataException>(() => Metrics(s, Metric(s, 0)));
    }

    [Fact]
    public void PendingEpochCannotActivateUntilEveryTaskHasTerminalEvidence()
    {
        var s = Attach(Reserve(Fresh(), "active", 0), "active");
        s = Metrics(s, Metric(s, 0, failures: 1)).State;
        Assert.Throws<InvalidOperationException>(() => s.Apply(Command(s, "activate")));
        Assert.Throws<InvalidOperationException>(() => Close(s, false));
        s = s.Apply(Command(s, "stopped") with { Token = "active", Fence = 1, TaskId = "local/active", ExitCode = 137 }).State;
        s = Close(s, false).Apply(Command(Close(s, false), "activate")).State;
        Assert.False(s.Campaign.Closures[0].Completed);
        Assert.Equal(100, s.Campaign.ReservedMicroUsd);
    }

    [Fact]
    public void FreshContractDoesNotRaiseLegacyStartLimit()
    {
        var plan = Fresh().Campaign.Boundary.Plan;
        Assert.Equal(plan, EpochWorkPlanJson.Parse(EpochWorkPlanJson.Serialize(plan), EpochWorkPlanJson.WireHash(plan)));
        Assert.Throws<InvalidDataException>(() => (plan with { SchemaVersion = "14B.epoch-plan.1" }).Validate());
        Assert.Throws<InvalidDataException>(() => (plan with { MaximumTotalStarts = 17 }).Validate());
        Assert.Throws<InvalidDataException>(() => AdaptiveCampaignSession.Create(plan, new(MaximumWorkers: 8), 1000, 100));
        Assert.Throws<ArgumentOutOfRangeException>(() => (Metric(Fresh(), 0) with { WindowSeconds = double.NaN }).Validate());
        Assert.Throws<ArgumentOutOfRangeException>(() => (Metric(Fresh(), 0) with { StoreLatencyMilliseconds = double.PositiveInfinity }).Validate());
    }

    [Fact]
    public void ProtocolRejectsUnknownAndDuplicatePropertiesWithoutSideEffects()
    {
        var input = JsonSerializer.Serialize(new { SchemaVersion = "14B.adaptive-request.1", Action = "inspect", State = Fresh() });
        var response = JsonSerializer.Deserialize<AdaptiveSessionTransition>(AdaptiveSessionProtocol.Process(input))!;
        Assert.True(response.Replayed); Assert.Null(response.NewReservation);
        Assert.Throws<InvalidDataException>(() => AdaptiveSessionProtocol.Process(input.Replace("\"Action\":\"inspect\"", "\"Action\":\"inspect\",\"Action\":\"inspect\"")));
        Assert.Throws<JsonException>(() => AdaptiveSessionProtocol.Process(input.Replace("\"Cancelled\":false", "\"Cancelled\":false,\"Ignored\":true")));
        Assert.Throws<InvalidDataException>(() => Fresh().Apply(Command(Fresh(), "cancel") with { Reason = "stop", Partition = 0 }));
    }

    [Fact]
    public void FileCasRetainsMemoryAndReservationsAcrossHostRestartAndLostResponse()
    {
        var directory = Path.Combine(Path.GetTempPath(), "adaptive-session-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new LocalAdaptiveSessionStore(directory, "adaptive-local"); store.Create(Fresh());
            var c = Command(store.Read(), "reserve") with { Token = "first", Partition = 0 };
            store.Apply(c); // Simulate a committed response lost by its caller.
            var restarted = new LocalAdaptiveSessionStore(directory, "adaptive-local");
            var replay = restarted.Apply(c); Assert.True(replay.Replayed); Assert.Null(replay.NewReservation);
            Assert.Equal(100, restarted.Read().Campaign.ReservedMicroUsd);
            Assert.Throws<InvalidOperationException>(() => restarted.Create(Fresh()));
            Assert.Throws<InvalidOperationException>(() => restarted.Apply(c with { RequestId = "competing", Token = "other", Partition = 1 }));
            var state = restarted.Read();
            restarted.Apply(Command(state, "metrics") with { Sample = Metric(state, 1), ExecutionProfileHash = state.Campaign.Boundary.Plan.Parameters.ExecutionProfileHash });
            Assert.Single(new LocalAdaptiveSessionStore(directory, "adaptive-local").Read().Window);
        }
        finally
        {
            foreach (var file in Directory.GetFiles(directory)) File.Delete(file);
            Directory.Delete(directory);
        }
    }
}
