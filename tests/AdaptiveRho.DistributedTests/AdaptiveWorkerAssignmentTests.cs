using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public class AdaptiveWorkerAssignmentTests
{
    private static AdaptiveWorkerAssignment Fixture(bool reservedOverhead = false)
    {
        var original = AdaptiveCampaignSessionTests.Fresh();
        var bounds = reservedOverhead ? original.Bounds with { ReservedOverheadPolicy =
            new("14B.reserved-overhead-policy.1", 810, 1000, AdaptiveCampaignSessionTests.Hash('a')) } : original.Bounds;
        var state = AdaptiveCampaignSession.Create(original.Campaign.Boundary.Plan, bounds, 1000, 100,
            telemetryPolicy: new());
        state = AdaptiveCampaignSessionTests.Attach(AdaptiveCampaignSessionTests.Reserve(state, "ticket", 0), "ticket");
        var plan = state.Campaign.Boundary.Plan;
        return new("14B.adaptive-worker-assignment.1", state, "ticket", 1, "local/ticket", plan.PlanHash,
            plan.Parameters.ExecutionProfileHash, 1500, 1000, 128);
    }

    [Fact]
    public void AttachedAssignmentRoundTripsStrictly()
    {
        var assignment = Fixture();
        Assert.Equal(0, AdaptiveWorkerAssignment.Parse(JsonSerializer.Serialize(assignment), 1000).Validate(1000).Partition);
    }

    [Fact]
    public void OptedInBudgetPolicyIsPartOfTheStrictWorkerBootstrap()
    {
        var assignment = Fixture(true) with { ProgressIntervalMilliseconds = 10000, MaximumSamples = 8 };
        var parsed = AdaptiveWorkerAssignment.Parse(JsonSerializer.Serialize(assignment), 1000);
        Assert.Equal(assignment.State.Bounds.ReservedOverheadPolicy, parsed.State.Bounds.ReservedOverheadPolicy);
        Assert.Equal(8, parsed.MaximumSamples);
        Assert.Equal(0, parsed.Validate(1000).Partition);
    }

    [Fact]
    public void WorkerRejectsPolicyChangedAfterSessionWasPinned()
    {
        var assignment = Fixture(true);
        var tampered = JsonSerializer.Serialize(assignment).Replace("\"FixedReservedMicroUsd\":810", "\"FixedReservedMicroUsd\":800");
        Assert.Throws<InvalidDataException>(() => AdaptiveWorkerAssignment.Parse(tampered, 1000));
    }

    [Theory]
    [InlineData("fence")][InlineData("task")][InlineData("plan")][InlineData("profile")]
    [InlineData("deadline")][InlineData("future")][InlineData("interval")][InlineData("samples")]
    [InlineData("cancelled")][InlineData("unattached")][InlineData("stopped")]
    public void RejectsStaleOrUnboundAssignments(string kind)
    {
        var a = Fixture();
        a = kind switch
        {
            "fence" => a with { Fence = 2 }, "task" => a with { TaskId = "foreign" },
            "plan" => a with { PlanHash = AdaptiveCampaignSessionTests.Hash('c') },
            "profile" => a with { ExecutionProfileHash = AdaptiveCampaignSessionTests.Hash('c') },
            "deadline" => a with { DeadlineUnixSeconds = 1000 }, "future" => a with { DeadlineUnixSeconds = 1601 },
            "interval" => a with { ProgressIntervalMilliseconds = 99 }, "samples" => a with { MaximumSamples = 129 },
            "cancelled" => a with { State = a.State with { Cancelled = true } },
            "unattached" => a with { State = a.State with { Tasks = [] } },
            "stopped" => a with { State = a.State.Apply(AdaptiveCampaignSessionTests.Command(a.State, "stopped") with
                { Token = "ticket", Fence = 1, TaskId = "local/ticket", ExitCode = 1 }).State },
            _ => throw new ArgumentException(kind)
        };
        Assert.Throws<InvalidDataException>(() => a.Validate(1000));
    }

    [Theory]
    [InlineData("unknown")][InlineData("duplicate")][InlineData("missing")][InlineData("nested")]
    public void RejectsAmbiguousJson(string kind)
    {
        var text = JsonSerializer.Serialize(Fixture());
        text = kind switch
        {
            "unknown" => "{\"Other\":true," + text[1..],
            "duplicate" => "{\"Fence\":1," + text[1..],
            "missing" => text.Replace("\"Fence\":1,", "", StringComparison.Ordinal),
            "nested" => text.Replace("\"Revision\":", "\"Revision\":0,\"Revision\":", StringComparison.Ordinal),
            _ => throw new ArgumentException(kind)
        };
        Assert.ThrowsAny<Exception>(() => AdaptiveWorkerAssignment.Parse(text, 1000));
    }
}
