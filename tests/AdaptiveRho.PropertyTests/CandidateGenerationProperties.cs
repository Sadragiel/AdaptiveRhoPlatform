using System.Text.Json;
using AdaptiveRho.Experiments;

namespace AdaptiveRho.PropertyTests;

public sealed class CandidateGenerationProperties
{
    private static CandidateGenerationSettings Settings(string output = "artifacts/step06-test", int contexts = 1) => new()
    {
        ExperimentId = "step06-test",
        RootSeed = 0x06062026,
        ContextCount = contexts,
        MinimumFieldBits = 9,
        MaximumFieldBits = 10,
        ContextModeName = "mixed",
        RValues = [8, 16, 32, 64],
        PoolSizePerContextPerR = 2,
        FamilyNames = ["random", "structured"],
        RejectInversePairs = true,
        OutputRoot = output,
    };

    [Fact]
    public void ContextAndPoolAreDeterministicAndIndependentlyValid()
    {
        var settings = Settings();
        var first = DeterministicContextGenerator.Generate(settings, 0);
        var second = DeterministicContextGenerator.Generate(settings, 0);
        Assert.Equal(first.Curve.Modulus.Value, second.Curve.Modulus.Value);
        Assert.Equal(first.Curve.A, second.Curve.A);
        Assert.Equal(first.Curve.B, second.Curve.B);
        Assert.Equal(first.HiddenScalar, second.HiddenScalar);
        var candidates = CandidatePoolGenerator.Generate(settings, first, new RejectionCounters());
        Assert.Equal(8, candidates.Count);
        Assert.Equal([8, 8, 16, 16, 32, 32, 64, 64], candidates.Select(item => item.Configuration.R));
        Assert.Equal(4, candidates.Count(item => item.Family == CandidateFamily.Random));
        Assert.Equal(4, candidates.Count(item => item.Family == CandidateFamily.Structured));
        foreach (var candidate in candidates) CandidatePoolGenerator.IndependentlyValidate(first, candidate);
    }

    [Fact]
    public void InterruptedRunResumesWithStableManifestAndGroupedSplits()
    {
        var root = Path.Combine(Path.GetTempPath(), "adaptive-rho-step06-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "artifacts"));
        try
        {
            var settings = Settings(contexts: 10) with { RValues = [8], PoolSizePerContextPerR = 1 };
            var partial = CandidateArtifactGenerator.Run(settings, root, 3);
            Assert.False(partial.IsComplete);
            Assert.Equal(3, partial.CompletedContexts);
            var complete = CandidateArtifactGenerator.Run(settings, root);
            Assert.True(complete.IsComplete);
            Assert.Equal(10, complete.CompletedContexts);
            Assert.Equal(10, complete.CandidateRows);
            Assert.Equal(8, complete.SplitCounts["train"]);
            Assert.Equal(1, complete.SplitCounts["validation"]);
            Assert.Equal(1, complete.SplitCounts["test"]);
            var replay = CandidateArtifactGenerator.Run(settings, root);
            Assert.Equal(complete.ManifestHash, replay.ManifestHash);
            Assert.Equal(complete.ConfigurationHash, replay.ConfigurationHash);
            Assert.Equal(10, Directory.GetFiles(Path.Combine(root, settings.OutputRoot, "candidates"), "*.jsonl").Length);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void OutputEscapesAndUnsupportedRangesAreRejected()
    {
        Assert.Throws<InvalidDataException>(() => Settings("../historical").Validate());
        Assert.Throws<InvalidDataException>(() => (Settings() with { MaximumFieldBits = 21 }).Validate());
    }

    [Fact]
    public void PilotSplitHasBothModelStrataInEveryPartition()
    {
        var settings = Settings(contexts: 20) with { GeneratorVersion = "pilot-contexts.1", RValues = [8],
            MinimumSubgroupBits = 7, MaximumSubgroupBits = 10 };
        var contexts = Enumerable.Range(0, 20).Select(i => DeterministicContextGenerator.Generate(settings, i)).ToArray();
        Assert.All(contexts, c => Assert.InRange(c.Subgroup.Order.Value.GetBitLength(), 7, 10));
        Assert.Equal(12, contexts.Count(c => c.Split == DatasetSplit.Train));
        Assert.Equal(4, contexts.Count(c => c.Split == DatasetSplit.Validation));
        Assert.Equal(4, contexts.Count(c => c.Split == DatasetSplit.Test));
        foreach (var split in Enum.GetValues<DatasetSplit>())
        {
            var group = contexts.Where(c => c.Split == split).ToArray();
            Assert.Equal(group.Length / 2, group.Count(c => c.EdwardsConvertible));
        }
        Assert.Throws<InvalidDataException>(() => (settings with { ContextCount = 21 }).Validate());
        Assert.Throws<InvalidDataException>(() => (settings with { MaximumFieldBits = 14 }).Validate());
    }
}
