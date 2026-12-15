using System.Text.Json;
using AdaptiveRho.Experiments;
using System.Security.Cryptography;
using AdaptiveRho.Parallel;

if (args is ["chapter4-full-transition", var transitionRole, var transitionBits, var relativeFixture, var transitionOutput])
{
    var root = FindProjectRoot(Directory.GetCurrentDirectory());
    var artifactPrefix = Path.Combine(root, "artifacts") + Path.DirectorySeparatorChar;
    var fixturePath = Path.GetFullPath(Path.Combine(root, relativeFixture));
    var resultPath = Path.GetFullPath(Path.Combine(root, transitionOutput));
    if (Path.IsPathFullyQualified(relativeFixture) || Path.IsPathFullyQualified(transitionOutput) ||
        !fixturePath.StartsWith(artifactPrefix, StringComparison.OrdinalIgnoreCase) ||
        !resultPath.StartsWith(artifactPrefix, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(resultPath, fixturePath, StringComparison.OrdinalIgnoreCase))
        throw new InvalidDataException("Fixture and result must be distinct paths under project artifacts.");
    var bits = int.Parse(transitionBits, System.Globalization.CultureInfo.InvariantCulture);
    Chapter4FullTransition.Run(transitionRole, bits, fixturePath, resultPath);
    Console.WriteLine(resultPath);
    return 0;
}

if (args is ["chapter4-point-addition", var role, var bitsText, var relativeOutput])
{
    var root = FindProjectRoot(Directory.GetCurrentDirectory());
    var destination = Path.GetFullPath(Path.Combine(root, relativeOutput));
    if (Path.IsPathFullyQualified(relativeOutput) ||
        !destination.StartsWith(Path.Combine(root, "artifacts") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
        throw new InvalidDataException("Research output must be project-relative under artifacts.");
    var bits = int.Parse(bitsText, System.Globalization.CultureInfo.InvariantCulture);
    Chapter4PointAddition.Run(bits, role, destination);
    Console.WriteLine(destination);
    return 0;
}

if (args.Length is 1 or 2 && args[0] == "calibrate-arithmetic")
{
    var report = JsonSerializer.Serialize(ArithmeticCalibration.Run());
    if (args.Length == 2)
    {
        var root = FindProjectRoot(Directory.GetCurrentDirectory());
        var destination = Path.GetFullPath(Path.Combine(root, args[1]));
        if (!destination.StartsWith(Path.Combine(root, "artifacts") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Calibration output must remain below artifacts.");
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        using var file = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        file.Write(System.Text.Encoding.UTF8.GetBytes(report)); file.Flush(true);
    }
    Console.WriteLine(report);
    return 0;
}

// Stateless portable controller, one request per process. No AWS credentials or side effects.
if (args is ["adaptive-session"])
{
    var input = new char[AdaptiveSessionProtocol.MaximumJsonCharacters + 1];
    var used = 0;
    while (used < input.Length)
    {
        var count = await Console.In.ReadAsync(input.AsMemory(used));
        if (count == 0) break;
        used += count;
    }
    try { Console.WriteLine(AdaptiveSessionProtocol.Process(new string(input, 0, used))); return 0; }
    catch (Exception error) when (error is InvalidDataException or InvalidOperationException or ArgumentException or
        JsonException or KeyNotFoundException or OverflowException)
    { Console.Error.WriteLine("Adaptive session request rejected: " + error.GetType().Name); return 2; }
}

// Portable smoke entry: host must impose process deadline/memory/cancellation.
if (args is ["rehearse-pilot-worker", var localPlan, "--workspace", var localWorkspace])
{
    if (!Path.IsPathFullyQualified(localWorkspace) || !Path.IsPathFullyQualified(localPlan)) return 2;
    var count = await PilotLocalRehearsal.RunAsync(localPlan, localWorkspace);
    Console.WriteLine(JsonSerializer.Serialize(new { completed_calibration_units = count, aws_calls = 0 }));
    return 0;
}

// Production pilot math entry. The trusted host pins/materializes the shard and
// owns publication/acceptance; this process performs no AWS calls.
if (args is ["run-pilot-shard", var shardPlan, "--workspace", var shardWorkspace, "--shard", var shardText])
{
    if (!Path.IsPathFullyQualified(shardWorkspace) || !Path.IsPathFullyQualified(shardPlan) ||
        !int.TryParse(shardText, out var shard) || shard is < 0 or > 1) return 2;
    var count = await PilotLocalRehearsal.RunPilotShardAsync(shardPlan, shardWorkspace, shard);
    Console.WriteLine(JsonSerializer.Serialize(new { completed_pilot_units = count, shard, aws_calls = 0, host_acceptance_required = true }));
    return 0;
}

// Portable smoke entry: host must impose process deadline/memory/cancellation.
if (args is ["generate-pilot-worker", var pilotConfig, "--workspace", var pilotWorkspace, "--settings-sha256", var pilotSettingsHash])
{
    Console.WriteLine(JsonSerializer.Serialize(PilotGenerationWorker.Run(pilotConfig, pilotWorkspace, pilotSettingsHash)));
    return 0;
}

// Portable smoke entry: host must impose process deadline/memory/cancellation.
// Never discover a solution root or resume an old output in this mode.
if (args is ["generate-worker", var workerConfig, "--workspace", var workerWorkspace])
{
    if (!Path.IsPathFullyQualified(workerWorkspace) || !Path.IsPathFullyQualified(workerConfig)) return 2;
    var workspace = Path.GetFullPath(workerWorkspace);
    if (!Directory.Exists(workspace) || (File.GetAttributes(workspace) & FileAttributes.ReparsePoint) != 0) return 2;
    var bounded = CandidateGenerationSettings.Load(workerConfig);
    if (bounded.ContextCount != 10 || bounded.MinimumFieldBits != 9 || bounded.MaximumFieldBits != 11
        || bounded.RValues is not [8] || bounded.PoolSizePerContextPerR != 4
        || bounded.OutputRoot != "artifacts/generation" || bounded.ShortCycleBound != 0
        || bounded.ContextModeName != "mixed" || !bounded.RejectInversePairs
        || bounded.FamilyNames is not ["random", "structured"])
        throw new InvalidDataException("Unapproved generation worker envelope.");
    var hashBefore = SHA256.HashData(File.ReadAllBytes(workerConfig));
    var artifacts = Path.Combine(workspace, "artifacts");
    if (Directory.Exists(artifacts) && (File.GetAttributes(artifacts) & FileAttributes.ReparsePoint) != 0) return 2;
    var output = Path.Combine(artifacts, "generation");
    if (Directory.Exists(output) || File.Exists(output)) throw new IOException("Generation output exists; fresh attempt required.");
    using (File.Open(Path.Combine(workspace, "generation-started"), FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
    var generated = CandidateArtifactGenerator.Run(bounded, workspace);
    if (!hashBefore.SequenceEqual(SHA256.HashData(File.ReadAllBytes(workerConfig)))) throw new IOException("Generation settings changed.");
    Console.WriteLine(JsonSerializer.Serialize(generated));
    return 0;
}

if (args.Length < 2 || args[0] is not ("generate-candidates" or "run-dp-experiment" or "simulate-controller" or "rehearse-pilot-series"))
{
    Console.Error.WriteLine("Usage: AdaptiveRho.Cli generate-candidates <config.json> [--max-contexts N] [--estimate-only] | run-dp-experiment <config.json> | simulate-controller <config.json>");
    return 2;
}

var configPath = Path.GetFullPath(args[1]);
var projectRoot = FindProjectRoot(Path.GetDirectoryName(configPath)!);
if (args[0] == "rehearse-pilot-series")
{
    var units = await PilotLocalRehearsal.RunAsync(configPath, projectRoot);
    Console.WriteLine(JsonSerializer.Serialize(new { completed_calibration_units = units, aws_calls = 0 }));
    return 0;
}
if (args[0] == "simulate-controller")
{
    var controllerSettings = ControllerSimulationSettings.Load(configPath);
    var controllerSummary = ControllerSimulationRunner.Run(controllerSettings, projectRoot);
    Console.WriteLine(JsonSerializer.Serialize(controllerSummary));
    return 0;
}
if (args[0] == "run-dp-experiment")
{
    var dpSettings = DistinguishedPointExperimentSettings.Load(configPath);
    var dpSummary = await DistinguishedPointExperimentRunner.RunAsync(dpSettings, projectRoot);
    Console.WriteLine(JsonSerializer.Serialize(dpSummary));
    return 0;
}
var settings = CandidateGenerationSettings.Load(configPath);
var estimate = CandidateArtifactGenerator.EstimateMaximumBytes(settings);
Console.WriteLine($"estimated_maximum_bytes={estimate}");
if (args.Contains("--estimate-only", StringComparer.Ordinal)) return 0;
int? maximumContexts = null;
var maxIndex = Array.IndexOf(args, "--max-contexts");
if (maxIndex >= 0)
{
    if (maxIndex + 1 >= args.Length || !int.TryParse(args[maxIndex + 1], out var parsed) || parsed < 1)
        throw new ArgumentException("--max-contexts requires a positive integer.");
    maximumContexts = parsed;
}
var summary = CandidateArtifactGenerator.Run(settings, projectRoot, maximumContexts);
Console.WriteLine(JsonSerializer.Serialize(summary));
return 0;

static string FindProjectRoot(string start)
{
    var current = new DirectoryInfo(start);
    while (current is not null)
    {
        if (File.Exists(Path.Combine(current.FullName, "AdaptiveRhoPlatform.sln"))) return current.FullName;
        current = current.Parent;
    }
    throw new DirectoryNotFoundException("Could not locate AdaptiveRhoPlatform.sln.");
}
