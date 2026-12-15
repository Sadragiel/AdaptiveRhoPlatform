using System.Text.Json;
using System.Globalization;
using System.Runtime.InteropServices;
using AdaptiveRho.Experiments;
using AdaptiveRho.Worker;
using Amazon;
using Amazon.DynamoDBv2;
using Amazon.Runtime;
using System.Security.Cryptography;
using AdaptiveRho.Parallel;

string? adaptiveAssignmentPath = null;
if (args is ["run-adaptive", var adaptiveConfig, "--workspace", var adaptiveWorkspace,
    "--timeout-seconds", var adaptiveTimeout, "--assignment", var assignmentPath,
    "--code-revision", var adaptiveRevision, "--dynamodb", var adaptiveEndpoint])
{
    adaptiveAssignmentPath = Path.GetFullPath(assignmentPath);
    var relative = Path.GetRelativePath(Path.GetFullPath(adaptiveWorkspace), adaptiveAssignmentPath);
    if (Path.IsPathRooted(relative) || relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).Contains("..")) return 2;
    if (new FileInfo(adaptiveAssignmentPath).Length > 262144) return 2;
    var assignment = AdaptiveWorkerAssignment.Parse(File.ReadAllText(adaptiveAssignmentPath), DateTimeOffset.UtcNow.ToUnixTimeSeconds());
    var ticket = assignment.Validate(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
    args = ["run-shared", adaptiveConfig, "--workspace", adaptiveWorkspace, "--timeout-seconds", adaptiveTimeout,
        "--partition-index", ticket.Partition.ToString(CultureInfo.InvariantCulture), "--partition-count",
        assignment.State.Campaign.Boundary.Plan.LogicalPartitions.ToString(CultureInfo.InvariantCulture),
        "--code-revision", adaptiveRevision, "--dynamodb", adaptiveEndpoint];
}
string? sharedEndpoint = null;
string? sharedRevision = null;
var partitionIndex = 0;
var partitionCount = 1;
if (args is ["run-shared", var sharedConfig, "--workspace", var sharedWorkspace,
    "--timeout-seconds", var sharedTimeout, "--partition-index", var partitionText,
    "--partition-count", var countText, "--code-revision", var revisionText, "--dynamodb", var endpointText])
{
    if (!int.TryParse(partitionText, NumberStyles.None, CultureInfo.InvariantCulture, out partitionIndex)
        || !int.TryParse(countText, NumberStyles.None, CultureInfo.InvariantCulture, out partitionCount)
        || partitionCount is < 1 or > 2 || partitionIndex < 0 || partitionIndex >= partitionCount
        || revisionText.Length != 40 || revisionText.Any(c => !char.IsAsciiHexDigit(c))) return 2;
    if (endpointText != "aws" && (!Uri.TryCreate(endpointText, UriKind.Absolute, out var endpoint)
        || endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1" || endpoint.AbsolutePath != "/"
        || endpoint.UserInfo.Length != 0 || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0)) return 2;
    sharedEndpoint = endpointText; sharedRevision = revisionText;
    args = ["run", sharedConfig, "--workspace", sharedWorkspace, "--timeout-seconds", sharedTimeout];
}

if (args is ["--health"])
{
    Console.WriteLine("healthy");
    return 0;
}
if (args is ["--health-url", var healthUrl])
{
    using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
    using var response = await client.GetAsync(healthUrl);
    response.EnsureSuccessStatusCode();
    Console.WriteLine("healthy");
    return 0;
}
string configPath;
string? explicitWorkspace = null;
var timeoutSeconds = 600;
if (args is ["run", var legacyConfig]) configPath = legacyConfig;
else if (args is ["run", var portableConfig, "--workspace", var workspace, "--timeout-seconds", var timeout]
    && int.TryParse(timeout, NumberStyles.None, CultureInfo.InvariantCulture, out timeoutSeconds)
    && timeoutSeconds is >= 1 and <= 600)
{
    configPath = portableConfig;
    explicitWorkspace = Path.GetFullPath(workspace);
}
else
{
    Console.Error.WriteLine("Usage: AdaptiveRho.Worker --health | --health-url <url> | run <dp-config.json> [--workspace <root> --timeout-seconds <1..600>]");
    return 2;
}
var fullConfig = Path.GetFullPath(configPath);
string projectRoot;
if (explicitWorkspace is null)
{
    var current = new DirectoryInfo(Path.GetDirectoryName(fullConfig)!);
    while (current is not null && !File.Exists(Path.Combine(current.FullName, "AdaptiveRhoPlatform.sln"))) current = current.Parent;
    if (current is null) throw new DirectoryNotFoundException("Could not locate AdaptiveRhoPlatform.sln.");
    projectRoot = current.FullName;
}
else
{
    if (!Directory.Exists(explicitWorkspace)) throw new DirectoryNotFoundException("Worker workspace is absent.");
    var relative = Path.GetRelativePath(explicitWorkspace, fullConfig);
    if (Path.IsPathRooted(relative) || relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).Contains(".."))
        throw new InvalidDataException("Worker config escaped workspace.");
    projectRoot = explicitWorkspace;
}
using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSeconds));
var adaptive = adaptiveAssignmentPath is null ? null : AdaptiveWorkerAssignment.Parse(
    File.ReadAllText(adaptiveAssignmentPath), DateTimeOffset.UtcNow.ToUnixTimeSeconds());
if (adaptive is not null)
{
    var remaining = DateTimeOffset.FromUnixTimeSeconds(adaptive.DeadlineUnixSeconds) - DateTimeOffset.UtcNow;
    if (remaining <= TimeSpan.Zero) return 124;
    cancellation.CancelAfter(remaining < TimeSpan.FromSeconds(timeoutSeconds) ? remaining : TimeSpan.FromSeconds(timeoutSeconds));
}
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cancellation.Cancel(); };
using var termination = OperatingSystem.IsWindows() ? null : PosixSignalRegistration.Create(PosixSignal.SIGTERM,
    context => { context.Cancel = true; cancellation.Cancel(); });
DistinguishedPointExperimentSummary summary;
try
{
    var settings = DistinguishedPointExperimentSettings.Load(fullConfig);
    if (sharedEndpoint is null)
        summary = await DistinguishedPointExperimentRunner.RunAsync(settings, projectRoot, cancellation.Token);
    else
    {
        if (settings.RunnerVersion != "step14a.1" || settings.WorkerCount != 1)
            throw new InvalidDataException("Shared worker requires portable output and one local worker.");
        var sdkConfig = new AmazonDynamoDBConfig { RegionEndpoint = RegionEndpoint.USEast1,
            MaxErrorRetry = 0, Timeout = TimeSpan.FromSeconds(10) };
        if (sharedEndpoint != "aws") sdkConfig.ServiceURL = sharedEndpoint;
        using var client = sharedEndpoint == "aws" ? new AmazonDynamoDBClient(sdkConfig)
            : new AmazonDynamoDBClient(new BasicAWSCredentials("localtest", "localtest"), sdkConfig);
        var assemblyFiles = Directory.GetFiles(AppContext.BaseDirectory, "*.dll").Order(StringComparer.Ordinal);
        var digestMaterial = string.Join('\n', assemblyFiles.Select(path => Path.GetFileName(path) + ":" +
            Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant()));
        var runtimeHash = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(digestMaterial))).ToLowerInvariant();
        summary = adaptive is null
            ? await DistinguishedPointExperimentRunner.RunSharedAsync(settings, projectRoot,
                (subgroup, target, scope) => new DynamoDistinguishedPointStore(client, subgroup, target, scope, sharedRevision!, runtimeHash),
                partitionIndex, partitionCount, cancellation.Token)
            : await DistinguishedPointExperimentRunner.RunAdaptiveSharedAsync(settings, projectRoot,
                (subgroup, target, scope) => new DynamoDistinguishedPointStore(client, subgroup, target, scope, sharedRevision!, runtimeHash,
                    adaptive.State.Campaign.Boundary.Plan.CampaignId),
                adaptive, new AdaptiveProgressChannel(adaptive.TaskId).Publish, cancellation.Token);
    }
}
catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
{
    Console.Error.WriteLine("Worker cancelled or deadline exceeded.");
    return 124;
}
Console.WriteLine(JsonSerializer.Serialize(summary));
// A partition can finish without seeing a solution; the shared reducer decides
// experiment success. Local legacy run still requires a verified solution.
return sharedEndpoint is not null || summary.Verified ? 0 : 1;
