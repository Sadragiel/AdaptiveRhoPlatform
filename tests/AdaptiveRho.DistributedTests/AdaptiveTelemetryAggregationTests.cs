using System.Collections.Immutable;
using System.Text.Json;
using System.Text.Json.Nodes;
using AdaptiveRho.Parallel;
using static AdaptiveRho.DistributedTests.AdaptiveCampaignSessionTests;

namespace AdaptiveRho.DistributedTests;

public sealed class AdaptiveTelemetryAggregationTests
{
    internal static AdaptiveCampaignSession Observed(int workers = 2, ControllerBounds? bounds = null)
    {
        var s = Fresh(workers, budget: 10000);
        s = AdaptiveCampaignSession.Create(s.Campaign.Boundary.Plan, bounds ?? s.Bounds, 10000, 100,
            telemetryPolicy: new(1000, 4000, 500));
        for (var p = 0; p < workers; p++)
        {
            s = s.Apply(Command(s, "reserve") with { Token = "worker" + p, Partition = p }).State;
            s = s.Apply(Command(s, "attach") with { Token = "worker" + p, Fence = 1, TaskId = "task/" + p }).State;
        }
        return s;
    }

    internal static AdaptiveWorkerObservation Report(AdaptiveCampaignSession s, int partition, long sequence, long milliseconds,
        long steps = 800, double latency = 10, long submissions = 1)
    {
        var ticket = s.Campaign.Starts.Last(t => t.Partition == partition);
        return new(s.Tasks.Single(t => t.Token == ticket.Token).TaskId, milliseconds,
            new(ticket.PlanHash, ticket.Token, ticket.Fence, partition, 2,
                new(sequence, s.Campaign.Boundary.Plan.Parameters.ExperimentId, s.Campaign.Boundary.Plan.Parameters.ConfigurationHash,
                    (milliseconds - 999000) / 1000d, steps, (int)(steps / 8), 1, 100, 0, 0, 0, 0, 1000,
                    submissions, latency, false)));
    }

    internal static AdaptiveSessionCommand Observe(AdaptiveCampaignSession s, long milliseconds,
        IEnumerable<AdaptiveWorkerObservation> reports, decimal cost = .0001m) =>
        Command(s, "observe") with { NowUnixSeconds = milliseconds / 1000,
            ExecutionProfileHash = s.Campaign.Boundary.Plan.Parameters.ExecutionProfileHash,
            Observation = new("14B.telemetry-round.1", milliseconds, cost, reports.ToImmutableArray()) };

    [Fact]
    public void ActualCounterDeltasAreAggregatedOnceWithWeightedLatencyAcrossRestart()
    {
        var s = Observed();
        s = s.Apply(Observe(s, 1000000, [Report(s, 0, 0, 1000000), Report(s, 1, 0, 1000000)])).State;
        Assert.False(s.Window[^1].ObservationComplete);
        // Serialization through the same strict CLI is a real cold-start state boundary.
        var json = AdaptiveSessionProtocol.Process(JsonSerializer.Serialize(new { SchemaVersion = "14B.adaptive-request.1", Action = "inspect", State = s }));
        s = JsonSerializer.Deserialize<AdaptiveSessionTransition>(json)!.State;
        var command = Observe(s, 1002000, [Report(s, 0, 1, 1002000, 1600, 110, 3), Report(s, 1, 1, 1002000, 1200, 40, 2)]);
        s = s.Apply(command).State;
        var metric = s.Window[^1];
        Assert.True(metric.ObservationComplete); Assert.Equal(1200, metric.Steps); Assert.Equal(2, metric.WindowSeconds);
        Assert.Equal(600, metric.StepsPerSecond); Assert.Equal(150, metric.DistinguishedPoints);
        Assert.Equal(130d / 3, metric.StoreLatencyMilliseconds, 8);
        Assert.Equal(200, metric.QueueCapacity); Assert.Equal(2, metric.QueueDepth); Assert.Equal(2000, metric.MemoryBytes);
        var replay = s.Apply(command); Assert.True(replay.Replayed); Assert.Same(s, replay.State); Assert.Null(replay.Decision);
        Assert.Equal(200, s.Campaign.ReservedMicroUsd); // Metrics cannot refund or allocate compute.
    }

    [Theory]
    [InlineData("plan")][InlineData("task")][InlineData("fence")][InlineData("partition")]
    [InlineData("experiment")][InlineData("config")][InlineData("counter")][InlineData("sequence")]
    [InlineData("conflict")][InlineData("future")][InlineData("profile")][InlineData("clock")]
    [InlineData("cost")][InlineData("nan")][InlineData("duplicates")]
    public void RejectsCorruptUnboundOrRegressedReportsWithoutMutatingBaseline(string corruption)
    {
        var s = Observed();
        s = s.Apply(Observe(s, 1000000, [Report(s, 0, 1, 1000000), Report(s, 1, 1, 1000000)])).State;
        var a = Report(s, 0, 2, 1001000, 1600); var progress = a.Progress; var telemetry = progress.Telemetry;
        a = corruption switch
        {
            "plan" => a with { Progress = progress with { PlanHash = Hash('b') } },
            "task" => a with { TaskId = "foreign-task" },
            "fence" => a with { Progress = progress with { Fence = 2 } },
            "partition" => a with { Progress = progress with { Partition = 1 } },
            "experiment" => a with { Progress = progress with { Telemetry = telemetry with { ExperimentId = "foreign" } } },
            "config" => a with { Progress = progress with { Telemetry = telemetry with { ConfigurationHash = Hash('b') } } },
            "counter" => a with { Progress = progress with { Telemetry = telemetry with { Steps = 799 } } },
            "sequence" => a with { Progress = progress with { Telemetry = telemetry with { Sequence = 0 } } },
            "conflict" => a with { Progress = progress with { Telemetry = telemetry with { Sequence = 1 } } },
            "future" => a with { GeneratedAtUnixMilliseconds = 1001001 },
            "nan" => a with { Progress = progress with { Telemetry = telemetry with { StoreLatencyMilliseconds = double.NaN } } },
            _ => a
        };
        var cmd = Observe(s, 1001000, corruption == "duplicates" ? [a, a] : [a, Report(s, 1, 2, 1001000, 1600)]);
        if (corruption == "profile") cmd = cmd with { ExecutionProfileHash = Hash('b') };
        if (corruption == "clock") cmd = cmd with { NowUnixSeconds = 1002 };
        if (corruption == "cost") cmd = cmd with { Observation = cmd.Observation! with { EstimatedCostUsd = 0 } };
        var before = JsonSerializer.Serialize(s);
        Assert.ThrowsAny<Exception>(() => s.Apply(cmd));
        Assert.Equal(before, JsonSerializer.Serialize(s));
    }

    [Fact]
    public void MissingOrDuplicateTelemetryCannotMasqueradeAsSlowdownButBudgetStillStops()
    {
        var s = Observed(1);
        var first = Report(s, 0, 0, 1000000);
        s = s.Apply(Observe(s, 1000000, [first])).State;
        s = s.Apply(Observe(s, 1001000, [Report(s, 0, 1, 1001000, 1600)])).State;
        var last = Report(s, 0, 2, 1002000, 2400);
        s = s.Apply(Observe(s, 1002000, [last])).State;
        var missing = s.Apply(Observe(s, 1003000, [last]));
        Assert.False(missing.State.Window[^1].ObservationComplete); Assert.Equal(1, missing.State.Window[^1].MissingWorkers);
        Assert.False(missing.Decision!.RequiresNewEpoch); Assert.Empty(missing.State.Telemetry!.Baseline);
        var stop = missing.State.Apply(Observe(missing.State, 1004000, [], .01m));
        Assert.True(stop.Decision!.StopRequested); Assert.Equal(1, stop.State.Campaign.ActiveReservations);
    }

    [Fact]
    public void AlignmentFailureRebaselinesInsteadOfMakingAnInflatedThroughputClaim()
    {
        var s = Observed(1);
        s = s.Apply(Observe(s, 1000000, [Report(s, 0, 0, 1000000)])).State;
        var report = Report(s, 0, 1, 1001000, 1600);
        report = report with { Progress = report.Progress with { Telemetry = report.Progress.Telemetry with { ElapsedSeconds = 50 } } };
        s = s.Apply(Observe(s, 1001000, [report])).State;
        Assert.False(s.Window[^1].ObservationComplete); Assert.Equal(0, s.Window[^1].Steps);
        Assert.Equal(1001000, s.Telemetry!.BaselineUnixMilliseconds);
    }

    [Fact]
    public void OnlyFreshFullCohortCanCauseMeasuredScaleUpAndItWaitsForStoppedEvidence()
    {
        var s = Observed(1);
        foreach (var (seq, steps) in new[] { (0, 800), (1, 1600), (2, 2400) })
            s = s.Apply(Observe(s, 1000000 + seq * 1000, [Report(s, 0, seq, 1000000 + seq * 1000, steps)])).State;
        var changed = s.Apply(Observe(s, 1003000, [Report(s, 0, 3, 1003000, 2560)]));
        s = changed.State;
        Assert.Contains(changed.Decision!.Commands, c => c.Kind == ResourceCommandKind.SetWorkerCount && c.Value == "2");
        Assert.Equal(1, s.Campaign.Boundary.Plan.Parameters.WorkerCount); Assert.Equal(2, s.Campaign.Boundary.Pending!.Target.Parameters.WorkerCount);
        Assert.Throws<InvalidOperationException>(() => s.Apply(Command(s, "activate") with { NowUnixSeconds = 1003 }));
        s = s.Apply(Command(s, "stopped") with { NowUnixSeconds = 1003, Token = "worker0", Fence = 1, TaskId = "task/0", ExitCode = 137 }).State;
        s = s.Apply(Command(s, "close") with { NowUnixSeconds = 1003, Succeeded = false, Reason = "controlled-drain" }).State;
        s = s.Apply(Command(s, "activate") with { NowUnixSeconds = 1003 }).State;
        Assert.Equal(2, s.Campaign.Boundary.Plan.Parameters.WorkerCount); Assert.Empty(s.Telemetry!.Baseline);
        Assert.Single(s.Telemetry.LastSeen); Assert.Equal(100, s.Campaign.ReservedMicroUsd); Assert.Equal(3, s.LastMetricSequence);
        Assert.ThrowsAny<Exception>(() => s.Apply(Observe(s, 1004000, [Report(s, 0, 4, 1004000, 3000)])));
    }

    [Fact]
    public void RepeatedMissingOwnerScalesDownWithoutFreeingItsSlotOrResettingBudget()
    {
        var s = Observed(bounds: new(MaximumWorkers: 2, MinimumSamples: 3, MovingWindow: 3, CooldownWindows: 0));
        s = s.Apply(Observe(s, 1000000, [Report(s, 0, 0, 1000000), Report(s, 1, 0, 1000000)])).State;
        for (var i = 1; i <= 3; i++) s = s.Apply(Observe(s, 1000000 + i * 1000, [])).State;
        Assert.Equal(1, s.Campaign.Boundary.Pending!.Target.Parameters.WorkerCount);
        Assert.Equal(2, s.Campaign.ActiveReservations); Assert.Equal(200, s.Campaign.ReservedMicroUsd);
    }

    [Fact]
    public void TaskStartupIsNotTreatedAsAReportedWorkerFailure()
    {
        var s = Observed();
        for (var i = 0; i < 4; i++) s = s.Apply(Observe(s, 1000000 + i * 1000, [])).State;
        Assert.Null(s.Campaign.Boundary.Pending); Assert.Equal(0, s.Window[^1].MissingWorkers);
        Assert.False(s.Window[^1].ObservationComplete); Assert.Equal(2, s.Campaign.ActiveReservations);
    }

    [Fact]
    public void SharedWireExampleRoundTripsThroughTypedContract()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "AdaptiveRhoPlatform.sln"))) directory = directory.Parent;
        using var json = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory!.FullName, "schemas/examples/v14b/adaptive-telemetry-round.example.json")));
        var round = json.RootElement.Deserialize<AdaptiveTelemetryRound>()!;
        Assert.Equal(JsonSerializer.Serialize(json.RootElement), JsonSerializer.Serialize(round));
        Assert.Equal(0, round.Reports[0].Progress.Telemetry.Sequence);
    }

    [Fact]
    public void TypedReaderRejectsEveryMissingRequiredObservationField()
    {
        var s = Observed(); var round = Observe(s, 1000000, [Report(s, 0, 0, 1000000)]).Observation!;
        var json = JsonSerializer.SerializeToNode(round)!;
        var paths = new string[][] { [], ["Reports", "0"], ["Reports", "0", "Progress"], ["Reports", "0", "Progress", "Telemetry"] };
        foreach (var path in paths)
        {
            JsonNode Navigate(JsonNode root)
            {
                foreach (var p in path) root = root is JsonArray ? root[int.Parse(p, System.Globalization.CultureInfo.InvariantCulture)]! : root[p]!;
                return root;
            }
            foreach (var key in Navigate(json).AsObject().Select(p => p.Key).Where(k => k != "ProposedConfigurationHash"))
            {
                var incomplete = json.DeepClone(); Navigate(incomplete).AsObject().Remove(key);
                Assert.Throws<JsonException>(() => incomplete.Deserialize<AdaptiveTelemetryRound>());
            }
        }
    }

    [Fact]
    public void StaleReportAndFinalReportDoNotProduceMeasurementWindows()
    {
        var s = Observed(1);
        s = s.Apply(Observe(s, 1000000, [Report(s, 0, 0, 1000000)])).State;
        s = s.Apply(Observe(s, 1006000, [Report(s, 0, 1, 1001000, 1600)])).State;
        Assert.False(s.Window[^1].ObservationComplete); Assert.Equal(1, s.Window[^1].MissingWorkers);
        var terminal = Report(s, 0, 2, 1007000, 2400);
        terminal = terminal with { Progress = terminal.Progress with { Telemetry = terminal.Progress.Telemetry with { Final = true } } };
        s = s.Apply(Observe(s, 1007000, [terminal])).State;
        Assert.False(s.Window[^1].ObservationComplete); Assert.Equal(0, s.Window[^1].MissingWorkers);
        Assert.Equal(1, s.Campaign.ActiveReservations);
        Assert.Throws<InvalidDataException>(() => s.Apply(Observe(s, 1008000, [Report(s, 0, 3, 1008000, 3200)])));
    }

    [Fact]
    public void VersionTwoCannotBypassObservationAndVersionOneRemainsUnchanged()
    {
        var s = Observed();
        Assert.Throws<InvalidOperationException>(() => s.Apply(Command(s, "metrics") with { Sample = Metric(s, 0), ExecutionProfileHash = s.Campaign.Boundary.Plan.Parameters.ExecutionProfileHash }));
        var legacy = Fresh(); Assert.DoesNotContain("Telemetry", JsonSerializer.Serialize(legacy));
        Assert.Throws<InvalidOperationException>(() => legacy.Apply(Observe(legacy, 1000000, [])));
    }
}
