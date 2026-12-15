using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.Experiments;

public sealed record ControllerSimulationSettings
{
    [JsonPropertyName("schema_version")] public string SchemaVersion { get; init; } = "1.0.0";
    [JsonPropertyName("simulation_id")] public string SimulationId { get; init; } = string.Empty;
    [JsonPropertyName("output_root")] public string OutputRoot { get; init; } = string.Empty;
    [JsonPropertyName("initial")] public required ControllerParameters Initial { get; init; }
    [JsonPropertyName("bounds")] public required ControllerBounds Bounds { get; init; }
    [JsonPropertyName("trace")] public required ControllerMetricSample[] Trace { get; init; }

    public ControllerSimulationSettings Validate()
    {
        if (SchemaVersion != "1.0.0" || string.IsNullOrWhiteSpace(SimulationId) || Trace.Length == 0)
            throw new InvalidDataException("Invalid controller simulation header.");
        if (string.IsNullOrWhiteSpace(OutputRoot) || Path.IsPathFullyQualified(OutputRoot) ||
            OutputRoot.Split('/', '\\').Contains("..", StringComparer.Ordinal))
            throw new InvalidDataException("Controller output_root must be project-relative.");
        _ = Bounds.Validate();
        foreach (var item in Trace) item.Validate();
        if (Trace.Select(x => x.Sequence).Distinct().Count() != Trace.Length ||
            !Trace.OrderBy(x => x.Sequence).Select(x => x.Sequence).SequenceEqual(Trace.Select(x => x.Sequence)))
            throw new InvalidDataException("Trace sequences must be unique and increasing.");
        return this;
    }

    public static ControllerSimulationSettings Load(string path) =>
        (JsonSerializer.Deserialize<ControllerSimulationSettings>(File.ReadAllText(path), JsonOptions.Strict)
         ?? throw new InvalidDataException("Controller simulation config is empty.")).Validate();
}

public sealed record ControllerSimulationSummary(string ManifestHash, IReadOnlyDictionary<string, string> ReplayHashes,
    IReadOnlyDictionary<string, int> ChangeCounts, long ArtifactBytes);

public static class ControllerSimulationRunner
{
    public static ControllerSimulationSummary Run(ControllerSimulationSettings settings, string projectRoot)
    {
        settings.Validate();
        var artifacts = Path.GetFullPath(Path.Combine(projectRoot, "artifacts")) + Path.DirectorySeparatorChar;
        var output = Path.GetFullPath(Path.Combine(projectRoot, settings.OutputRoot));
        if (!output.StartsWith(artifacts, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Controller output escaped artifacts root.");
        Directory.CreateDirectory(output);

        var controllers = new IAlgorithmResourceController[]
        {
            new DisabledController(), new StaticController(), new HeuristicAdaptiveController(settings.Bounds)
        };
        var results = controllers.Select(controller => ControllerReplay.Run(settings.Trace, settings.Initial, controller)).ToArray();
        foreach (var result in results)
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(new
            {
                schema_version = settings.SchemaVersion, simulation_id = settings.SimulationId,
                mode = result.Mode.ToString(), result.TotalSteps, result.TotalDistinguishedPoints,
                result.TotalEstimatedCostUsd, result.ReplayHash, result.FinalParameters, result.Decisions
            }, JsonOptions.Indented);
            AtomicWrite(Path.Combine(output, $"{ToKebab(result.Mode)}.json"), bytes);
        }

        var comparisons = results.Select(result => new
        {
            mode = result.Mode.ToString(), result.TotalSteps, result.TotalDistinguishedPoints,
            result.TotalEstimatedCostUsd, changes = result.Decisions.Count(x => x.RequiresNewEpoch),
            stopped = result.Decisions.Any(x => x.StopRequested), result.ReplayHash
        }).ToArray();
        var comparisonBytes = JsonSerializer.SerializeToUtf8Bytes(new
        {
            schema_version = settings.SchemaVersion, workload_id = settings.SimulationId,
            note = "All policies replay the same ordered metric workload; controller actions are abstract commands.",
            comparisons
        }, JsonOptions.Indented);
        AtomicWrite(Path.Combine(output, "comparison.json"), comparisonBytes);

        var files = Directory.GetFiles(output).Where(path => !path.EndsWith("manifest.json", StringComparison.OrdinalIgnoreCase) &&
            !path.EndsWith("manifest.sha256", StringComparison.OrdinalIgnoreCase)).Order(StringComparer.Ordinal).ToArray();
        var manifest = new
        {
            schema_version = settings.SchemaVersion, simulation_id = settings.SimulationId, complete = true,
            files = files.Select(path => new { name = Path.GetFileName(path), sha256 = Hash(File.ReadAllBytes(path)) }).ToArray(),
            replay_hashes = results.ToDictionary(x => x.Mode.ToString(), x => x.ReplayHash),
            changes = results.ToDictionary(x => x.Mode.ToString(), x => x.Decisions.Count(d => d.RequiresNewEpoch))
        };
        var manifestBytes = JsonSerializer.SerializeToUtf8Bytes(manifest, JsonOptions.Indented);
        AtomicWrite(Path.Combine(output, "manifest.json"), manifestBytes);
        var manifestHash = Hash(manifestBytes);
        AtomicWrite(Path.Combine(output, "manifest.sha256"), Encoding.ASCII.GetBytes(manifestHash + "  manifest.json\n"));
        return new(manifestHash, results.ToDictionary(x => x.Mode.ToString(), x => x.ReplayHash),
            results.ToDictionary(x => x.Mode.ToString(), x => x.Decisions.Count(d => d.RequiresNewEpoch)),
            Directory.GetFiles(output).Sum(path => new FileInfo(path).Length));
    }

    private static string ToKebab(ControllerMode mode) => mode switch
    {
        ControllerMode.HeuristicAdaptive => "heuristic-adaptive", ControllerMode.Disabled => "disabled", _ => "static"
    };
    private static string Hash(byte[] bytes) => "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static void AtomicWrite(string path, byte[] bytes)
    {
        var temporary = path + ".tmp";
        File.WriteAllBytes(temporary, bytes);
        File.Move(temporary, path, true);
    }
}
