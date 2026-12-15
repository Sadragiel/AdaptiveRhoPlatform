using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.ML.OnnxRuntime;

namespace AdaptiveRho.Neural;

public sealed record CandidateScorerBatch(
    int BatchSize,
    float[] Steps,
    float[] Mask,
    float[] Context);

public sealed class OnnxCandidateScorer : IDisposable
{
    public const string InterfaceVersion = "1.0.0";
    public const int MaximumSteps = 64;
    public const int StepFeatureCount = 4;
    public const int ContextFeatureCount = 8;
    private static readonly string[] RequiredInputs = ["steps", "mask", "context"];
    private static readonly string[] RequiredOutputs = ["score"];

    private readonly InferenceSession _session;

    public OnnxCandidateScorer(string modelPath, string expectedSha256)
    {
        if (!File.Exists(modelPath)) throw new FileNotFoundException("ONNX model was not found.", modelPath);
        var actual = "sha256:" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(modelPath))).ToLowerInvariant();
        if (!string.Equals(actual, expectedSha256, StringComparison.Ordinal))
            throw new InvalidDataException($"ONNX model hash mismatch: expected {expectedSha256}, actual {actual}.");
        _session = new InferenceSession(modelPath);
        if (!_session.InputNames.SequenceEqual(RequiredInputs, StringComparer.Ordinal) ||
            !_session.OutputNames.SequenceEqual(RequiredOutputs, StringComparer.Ordinal))
            throw new InvalidDataException("ONNX input/output interface does not match version 1.0.0.");
    }

    public float[] Score(CandidateScorerBatch batch)
    {
        if (batch.BatchSize < 1 || batch.Steps.Length != batch.BatchSize * MaximumSteps * StepFeatureCount ||
            batch.Mask.Length != batch.BatchSize * MaximumSteps ||
            batch.Context.Length != batch.BatchSize * ContextFeatureCount)
            throw new ArgumentException("Candidate scorer tensor shape mismatch.", nameof(batch));
        if (batch.Steps.Any(value => !float.IsFinite(value)) || batch.Mask.Any(value => value is not (0f or 1f)) ||
            batch.Context.Any(value => !float.IsFinite(value)))
            throw new ArgumentException("Candidate scorer tensors contain invalid values.", nameof(batch));

        using var steps = OrtValue.CreateTensorValueFromMemory(batch.Steps, [batch.BatchSize, MaximumSteps, StepFeatureCount]);
        using var mask = OrtValue.CreateTensorValueFromMemory(batch.Mask, [batch.BatchSize, MaximumSteps]);
        using var context = OrtValue.CreateTensorValueFromMemory(batch.Context, [batch.BatchSize, ContextFeatureCount]);
        var inputs = new Dictionary<string, OrtValue>(StringComparer.Ordinal)
        {
            ["steps"] = steps, ["mask"] = mask, ["context"] = context,
        };
        using var options = new RunOptions();
        using var outputs = _session.Run(options, inputs, _session.OutputNames);
        return outputs[0].GetTensorDataAsSpan<float>().ToArray();
    }

    public static (CandidateScorerBatch Batch, float[] Expected, string ModelHash, float Tolerance) LoadParityFixture(string path)
    {
        using var document = JsonDocument.Parse(File.ReadAllBytes(path));
        var root = document.RootElement;
        if (root.GetProperty("schema_version").GetString() != InterfaceVersion)
            throw new InvalidDataException("Unsupported ONNX parity fixture version.");
        var shape = root.GetProperty("shape");
        var batch = shape.GetProperty("steps")[0].GetInt32();
        static float[] Flatten(JsonElement element) => element.EnumerateArray()
            .SelectMany(row => row.ValueKind == JsonValueKind.Array
                ? row.EnumerateArray().SelectMany(cell => cell.ValueKind == JsonValueKind.Array
                    ? cell.EnumerateArray().Select(value => value.GetSingle())
                    : new[] { cell.GetSingle() })
                : new[] { row.GetSingle() }).ToArray();
        var value = new CandidateScorerBatch(batch, Flatten(root.GetProperty("steps")),
            Flatten(root.GetProperty("mask")), Flatten(root.GetProperty("context")));
        return (value, Flatten(root.GetProperty("expected_score")),
            root.GetProperty("model_sha256").GetString()!, root.GetProperty("tolerance").GetSingle());
    }

    public void Dispose() => _session.Dispose();
}
