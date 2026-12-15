using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.DistributedTests;

public sealed class EpochWorkPlanJsonTests
{
    [Fact]
    public void AdaptiveVectorMatchesTypeScriptWithoutRelaxingVersionOne()
    {
        using var example = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "adaptive-epoch-work-plan.example.json")));
        using var expected = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "adaptive-epoch-work-plan.expected.json")));
        var canonical = JsonSerializer.Serialize(example.RootElement);
        var hash = expected.RootElement.GetProperty("wire_hash").GetString()!;
        var plan = EpochWorkPlanJson.Parse(canonical, hash);
        Assert.Equal("14B.epoch-plan.2", plan.SchemaVersion); Assert.Equal(10, plan.MaximumTotalStarts);
        Assert.Equal(hash, EpochWorkPlanJson.WireHash(plan));
        Assert.Throws<InvalidDataException>(() => (plan with { SchemaVersion = "14B.epoch-plan.1" }).Validate());
    }
    private static string Examples()
    {
        var path = new DirectoryInfo(AppContext.BaseDirectory);
        while (path is not null && !File.Exists(Path.Combine(path.FullName, "AdaptiveRhoPlatform.sln"))) path = path.Parent;
        return Path.Combine(path?.FullName ?? throw new DirectoryNotFoundException(), "schemas", "examples", "v14b");
    }

    private static (string Json, string Hash) Fixture()
    {
        using var plan = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "epoch-work-plan.example.json")));
        using var expected = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "epoch-work-plan.expected.json")));
        return (JsonSerializer.Serialize(plan.RootElement), expected.RootElement.GetProperty("wire_hash").GetString()!);
    }

    [Fact]
    public void ActualHeuristicDecisionMatchesSharedTypeScriptTransitionVector()
    {
        var (json, hash) = Fixture(); var plan = EpochWorkPlanJson.Parse(json, hash);
        var p = plan.Parameters;
        var sample = new ControllerMetricSample(3, p.EpochId, p.ConfigurationHash,
            100, 1, 10, 0, 8, 1, 0, 0, 0, 1024, 0, 2, 0, .85m, 1m);
        var decision = new HeuristicAdaptiveController(new(MinimumSamples: 1)).Decide([sample], p);
        using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "controller-scale-down.expected.json")));
        Assert.Equal(JsonSerializer.Serialize(fixture.RootElement.GetProperty("decision")), JsonSerializer.Serialize(decision));
        var intent = EpochDecisionBridge.Prepare(plan, decision);
        Assert.Equal(fixture.RootElement.GetProperty("decision_hash").GetString(), intent.DecisionHash);
        Assert.Equal(fixture.RootElement.GetProperty("target_wire_hash").GetString(), EpochWorkPlanJson.WireHash(intent.Target));
    }

    [Fact]
    public void SharedVectorMatchesCanonicalBytesProfileHashAndWalkOwnership()
    {
        var (json, hash) = Fixture(); var plan = EpochWorkPlanJson.Parse(json, hash);
        Assert.Equal(json, EpochWorkPlanJson.Serialize(plan)); Assert.Equal(hash, EpochWorkPlanJson.WireHash(plan));
        Assert.NotEqual(hash, plan.PlanHash); // Deliberately separate from old local serializer identity.
        using var expected = JsonDocument.Parse(File.ReadAllText(Path.Combine(Examples(), "epoch-work-plan.expected.json")));
        var partitions = expected.RootElement.GetProperty("partitions");
        for (var p = 0; p < 2; p++)
            Assert.Equal(partitions[p].EnumerateArray().Select(x => x.GetInt32()), plan.WalkIndices(p, 7));
    }

    [Fact]
    public void AmbiguousTamperedAndNoncanonicalBytesAreRejectedEvenWithRecomputedHash()
    {
        var (json, _) = Fixture();
        foreach (var bad in new[] { json + "\n", json.Replace("2000", "2e3"), json.Replace("2000", "2000.0"),
            json.Replace("parity-campaign", "\\u0070arity-campaign"), json.Replace("{", "{\"desired_workers\":1,"),
            json.Replace("\"schema_version\":\"14B.work-plan.1\",", ""), json.Replace("2000", "9007199254740992"),
            json.Replace("\"maximum_total_starts\":3", "\"maximum_total_starts\":4"),
            json.Replace("\"desired_workers\":2", "\"desired_workers\":1"), json.Replace("}", ",\"extra\":1}") })
            Assert.Throws<InvalidDataException>(() => EpochWorkPlanJson.Parse(bad, ControllerIdentity.Hash(bad)));
        Assert.Throws<InvalidDataException>(() => EpochWorkPlanJson.Parse(json, "sha256:" + new string('0', 64)));
        var plan = EpochWorkPlanJson.Parse(json, ControllerIdentity.Hash(json));
        Assert.Throws<InvalidDataException>(() => EpochWorkPlanJson.Serialize(plan with { CampaignId = "ends-with-newline\n" }));
    }

    [Fact]
    public void SafeIntegerBoundaryAndSerialSchedulingPreserveAssignments()
    {
        var (json, hash) = Fixture(); var plan = EpochWorkPlanJson.Parse(json, hash);
        var serial = plan with { Parameters = plan.Parameters with { WorkerCount = 1 }, DeadlineUnixSeconds = EpochWorkPlanJson.MaximumSafeInteger };
        var encoded = EpochWorkPlanJson.Serialize(serial);
        Assert.Equal(serial, EpochWorkPlanJson.Parse(encoded, ControllerIdentity.Hash(encoded)));
        Assert.Equal(plan.WalkIndices(0, 7), serial.WalkIndices(0, 7));
        Assert.Throws<InvalidDataException>(() => EpochWorkPlanJson.Serialize(serial with { DeadlineUnixSeconds = EpochWorkPlanJson.MaximumSafeInteger + 1 }));
    }
}
