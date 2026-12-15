using AdaptiveRho.Neural;

namespace AdaptiveRho.IntegrationTests;

public sealed class OnnxCandidateScorerTests
{
    [Fact]
    public void CSharpRuntimeMatchesAcceptedPythonFixture()
    {
        var root = FindProjectRoot();
        var modelRoot = Path.Combine(root, "artifacts", "models", "step08-calibration");
        var fixture = OnnxCandidateScorer.LoadParityFixture(Path.Combine(modelRoot, "onnx-parity-fixture.json"));
        using var scorer = new OnnxCandidateScorer(Path.Combine(modelRoot, "accepted-model.onnx"), fixture.ModelHash);
        var actual = scorer.Score(fixture.Batch);
        Assert.Equal(fixture.Expected.Length, actual.Length);
        Assert.True(actual.Zip(fixture.Expected).Max(pair => Math.Abs(pair.First - pair.Second)) <= fixture.Tolerance);
    }

    [Fact]
    public void HashMismatchFailsClosed()
    {
        var model = Path.Combine(FindProjectRoot(), "artifacts", "models", "step08-calibration", "accepted-model.onnx");
        Assert.Throws<InvalidDataException>(() => new OnnxCandidateScorer(model, "sha256:" + new string('0', 64)));
    }

    private static string FindProjectRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null && !File.Exists(Path.Combine(current.FullName, "AdaptiveRhoPlatform.sln"))) current = current.Parent;
        return current?.FullName ?? throw new DirectoryNotFoundException("AdaptiveRhoPlatform.sln not found.");
    }
}
