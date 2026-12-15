using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Parallel;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Experiments;

public sealed record DistinguishedPointExperimentSettings
{
    [JsonPropertyName("schema_version")] public string SchemaVersion { get; init; } = "1.0.0";
    [JsonPropertyName("runner_version")] public string RunnerVersion { get; init; } = "step10.1";
    [JsonPropertyName("experiment_id")] public string ExperimentId { get; init; } = "step10-smoke";
    [JsonPropertyName("context_path")] public string ContextPath { get; init; } = string.Empty;
    [JsonPropertyName("selected_policy_path")] public string SelectedPolicyPath { get; init; } = string.Empty;
    [JsonPropertyName("expected_policy_sha256")] public string ExpectedPolicySha256 { get; init; } = string.Empty;
    [JsonPropertyName("output_root")] public string OutputRoot { get; init; } = string.Empty;
    [JsonPropertyName("worker_count")] public int WorkerCount { get; init; }
    [JsonPropertyName("walk_count")] public int WalkCount { get; init; }
    [JsonPropertyName("distinguished_bits")] public int DistinguishedBits { get; init; }
    [JsonPropertyName("max_segment_steps")] public int MaxSegmentSteps { get; init; }
    [JsonPropertyName("batch_size")] public int BatchSize { get; init; }
    [JsonPropertyName("queue_capacity")] public int QueueCapacity { get; init; }
    [JsonPropertyName("lease_milliseconds")] public int LeaseMilliseconds { get; init; }
    [JsonPropertyName("max_lease_attempts")] public int MaxLeaseAttempts { get; init; }
    [JsonPropertyName("durable_store")] public bool DurableStore { get; init; }
    [JsonPropertyName("paired_start_seed"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ulong? PairedStartSeed { get; init; }

    public DistinguishedPointExperimentSettings Validate()
    {
        if (SchemaVersion != "1.0.0" || RunnerVersion is not (ExperimentOutputJson.LegacyVersion or ExperimentOutputJson.PortableVersion or ExperimentOutputJson.PilotVersion))
            throw new NotSupportedException("Unsupported DP experiment schema.");
        if (RunnerVersion == ExperimentOutputJson.PilotVersion)
        {
            if (PairedStartSeed is null || WorkerCount > 2 || WalkCount > 4096 || MaxSegmentSteps > 4096 ||
                BatchSize > 64 || QueueCapacity > 128 || MaxLeaseAttempts > 3)
                throw new InvalidDataException("Pilot unit exceeds its bounded paired workload.");
        }
        else if (PairedStartSeed is not null) throw new InvalidDataException("Paired starts require pilot-unit.1.");
        _ = new ExperimentId(ExperimentId);
        foreach (var path in new[] { ContextPath, SelectedPolicyPath, OutputRoot })
            if (string.IsNullOrWhiteSpace(path) || Path.IsPathFullyQualified(path) || path.Split('/', '\\').Contains("..", StringComparer.Ordinal))
                throw new InvalidDataException("DP experiment paths must be safe project-relative paths.");
        if (!ExpectedPolicySha256.StartsWith("sha256:", StringComparison.Ordinal) || ExpectedPolicySha256.Length != 71)
            throw new InvalidDataException("expected_policy_sha256 is invalid.");
        _ = new DistinguishedSearchSettings(WorkerCount, WalkCount, DistinguishedBits, MaxSegmentSteps,
            BatchSize, QueueCapacity, TimeSpan.FromMilliseconds(LeaseMilliseconds), MaxLeaseAttempts).Validate();
        return this;
    }

    public static DistinguishedPointExperimentSettings Load(string path) =>
        (JsonSerializer.Deserialize<DistinguishedPointExperimentSettings>(File.ReadAllText(path), JsonOptions.Strict)
         ?? throw new InvalidDataException("DP experiment config is empty.")).Validate();
}

public sealed record DistinguishedPointExperimentSummary(
    string ManifestHash, string LogicalSignature, string? DiscreteLog, bool Verified,
    DistinguishedSearchMetrics Metrics, long ArtifactBytes);

public static class DistinguishedPointExperimentRunner
{
    public static Task<DistinguishedPointExperimentSummary> RunAsync(
        DistinguishedPointExperimentSettings settings, string projectRoot, CancellationToken cancellationToken = default) =>
        RunSharedAsync(settings, projectRoot, cancellationToken: cancellationToken);

    public static Task<DistinguishedPointExperimentSummary> RunSharedAsync(
        DistinguishedPointExperimentSettings settings, string projectRoot,
        Func<PrimeSubgroup, WeierstrassPoint, DistinguishedPointScope, IDistinguishedPointStore>? storeFactory = null,
        int partitionIndex = 0, int partitionCount = 1, CancellationToken cancellationToken = default) =>
        RunCoreAsync(settings, projectRoot, storeFactory, partitionIndex, partitionCount, null, null, cancellationToken);

    public static Task<DistinguishedPointExperimentSummary> RunAdaptiveSharedAsync(
        DistinguishedPointExperimentSettings settings, string projectRoot,
        Func<PrimeSubgroup, WeierstrassPoint, DistinguishedPointScope, IDistinguishedPointStore> storeFactory,
        AdaptiveWorkerAssignment adaptive, Func<BoundedPartitionProgress, CancellationToken, ValueTask> progress,
        CancellationToken cancellationToken = default) =>
        RunCoreAsync(settings, projectRoot, storeFactory, adaptive.Validate(DateTimeOffset.UtcNow.ToUnixTimeSeconds()).Partition,
            adaptive.State.Campaign.Boundary.Plan.LogicalPartitions, adaptive, progress, cancellationToken);

    private static async Task<DistinguishedPointExperimentSummary> RunCoreAsync(
        DistinguishedPointExperimentSettings settings, string projectRoot,
        Func<PrimeSubgroup, WeierstrassPoint, DistinguishedPointScope, IDistinguishedPointStore>? storeFactory,
        int partitionIndex, int partitionCount, AdaptiveWorkerAssignment? adaptive,
        Func<BoundedPartitionProgress, CancellationToken, ValueTask>? progress, CancellationToken cancellationToken)
    {
        settings.Validate();
        if ((adaptive is null) != (progress is null)) throw new InvalidDataException("Adaptive work requires acknowledged progress.");
        if (adaptive is not null)
        {
            var ticket = adaptive.Validate(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            if (settings.RunnerVersion is not (ExperimentOutputJson.PortableVersion or ExperimentOutputJson.PilotVersion) ||
                partitionIndex != ticket.Partition || partitionCount != adaptive.State.Campaign.Boundary.Plan.LogicalPartitions)
                throw new InvalidDataException("Adaptive logical ownership mismatch.");
        }
        var artifacts = Path.GetFullPath(Path.Combine(projectRoot, "artifacts")) + Path.DirectorySeparatorChar;
        string Resolve(string value)
        {
            var path = Path.GetFullPath(Path.Combine(projectRoot, value));
            if (!path.StartsWith(artifacts, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("DP path escaped artifacts root.");
            return path;
        }
        var contextPath = Resolve(settings.ContextPath);
        var policyPath = Resolve(settings.SelectedPolicyPath);
        var output = Resolve(settings.OutputRoot);
        if (HashFile(policyPath) != settings.ExpectedPolicySha256) throw new InvalidDataException("Selected policy hash mismatch.");
        Directory.CreateDirectory(output);

        using var contextDocument = JsonDocument.Parse(File.ReadAllText(contextPath));
        var context = contextDocument.RootElement;
        var curve = new ShortWeierstrassCurve(new PrimeModulus(Parse(context, "modulus")), Parse(context, "a"), Parse(context, "b"),
            new FullCurveOrder(Parse(context, "full_curve_order")));
        var generator = context.GetProperty("generator");
        var subgroup = new PrimeSubgroup(curve, curve.Point(Parse(generator, "x"), Parse(generator, "y")),
            new SubgroupOrder(Parse(context, "subgroup_order")));
        var targetDocument = context.GetProperty("target");
        var target = curve.Point(Parse(targetDocument, "x"), Parse(targetDocument, "y"));
        using var policyDocument = JsonDocument.Parse(File.ReadAllText(policyPath));
        var policy = policyDocument.RootElement;
        var configuration = WalkConfigurationJson.Load(policy.GetProperty("walk_configuration").GetRawText(), curve);
        if (WalkConfiguration.IsNative(configuration.ArithmeticMode) && settings.RunnerVersion != ExperimentOutputJson.PilotVersion)
            throw new InvalidDataException("Native v2 execution requires an explicit pilot runner identity.");
        if (policy.GetProperty("configuration_hash").GetString() != configuration.ConfigurationHash.Value)
            throw new InvalidDataException("Policy and executable configuration hashes differ.");
        var scope = new DistinguishedPointScope(new(settings.ExperimentId), configuration.ContextId,
            configuration.CurveId, configuration.SubgroupId, configuration.ConfigurationHash);
        var search = new DistinguishedSearchSettings(settings.WorkerCount, settings.WalkCount, settings.DistinguishedBits,
            settings.MaxSegmentSteps, settings.BatchSize, settings.QueueCapacity,
            TimeSpan.FromMilliseconds(settings.LeaseMilliseconds), settings.MaxLeaseAttempts) { PairedStartSeed = settings.PairedStartSeed };

        IDistinguishedPointStore store;
        DurableFileDistinguishedPointStore? durable = null;
        if (storeFactory is not null) store = storeFactory(subgroup, target, scope);
        else if (settings.DurableStore)
        {
            durable = new(Path.Combine(output, "distinguished-points.jsonl"), subgroup, target);
            store = durable;
        }
        else store = new InMemoryDistinguishedPointStore(subgroup, target);
        try
        {
            var kernel = new RAddingWalkKernel(subgroup, target, configuration);
            if (settings.RunnerVersion == ExperimentOutputJson.PilotVersion)
                PilotPolicyBinding.Validate(policy, kernel);
            var result = adaptive is null
                ? await new ParallelDistinguishedSearchEngine(kernel, scope, search, store,
                    partitionIndex: partitionIndex, partitionCount: partitionCount).RunAsync(cancellationToken).ConfigureAwait(false)
                : (await BoundedPartitionSearch.RunWithProgressAsync(adaptive.State.Campaign, adaptive.Token, adaptive.Fence,
                    kernel, scope, search, store, DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                    progress!, TimeSpan.FromMilliseconds(adaptive.ProgressIntervalMilliseconds), adaptive.MaximumSamples,
                    cancellationToken: cancellationToken).ConfigureAwait(false)).Search;
            var verified = result.DiscreteLog is not null && curve.Multiply(subgroup.Generator, result.DiscreteLog.Value).Equals(target);
            var resultDocument = new
            {
                schema_version = "1.0.0", runner_version = settings.RunnerVersion, experiment_id = settings.ExperimentId,
                context_id = configuration.ContextId.Value, curve_id = configuration.CurveId.Value,
                subgroup_id = configuration.SubgroupId.Value, configuration_hash = configuration.ConfigurationHash.Value,
                selected_policy_sha256 = settings.ExpectedPolicySha256, worker_count = settings.WorkerCount,
                discrete_log = result.DiscreteLog?.ToString(CultureInfo.InvariantCulture), verified,
                logical_signature = result.LogicalSignature,
                logical_metrics = new { result.Metrics.Steps, result.Metrics.SubmittedPoints, result.Metrics.StoredPoints,
                    result.Metrics.RetryDeliveries, result.Metrics.DuplicateStates, result.Metrics.InformativeCollisions,
                    result.Metrics.UninformativeCollisions, result.Metrics.LeaseRetries, result.Metrics.InjectedFailures,
                    result.Metrics.DistinguishedRate }
            };
            var resultBytes = ExperimentOutputJson.Serialize(resultDocument, settings.RunnerVersion);
            AtomicWrite(Path.Combine(output, "result.json"), resultBytes);
            var runtimeBytes = ExperimentOutputJson.Serialize(new { schema_version = "1.0.0",
                note = "observational runtime is excluded from deterministic manifest hashes",
                result.Metrics.ElapsedSeconds, result.Metrics.StepsPerSecond, result.Metrics.DistinguishedPerSecond,
                result.Metrics.PeakQueueDepth, result.Metrics.QueueCapacity,
                result.Metrics.MeanStoreLatencyMilliseconds, result.Metrics.ManagedMemoryBytes,
                result.Metrics.RestartRate }, settings.RunnerVersion);
            AtomicWrite(Path.Combine(output, "runtime.json"), runtimeBytes);
            if (settings.RunnerVersion == ExperimentOutputJson.PilotVersion)
                AtomicWrite(Path.Combine(output, "pilot-observation.json"), ExperimentOutputJson.Serialize(new
                {
                    schema_version = "pilot-observation.1", settings.PairedStartSeed,
                    arithmetic_mode = WalkConfiguration.ToWire(configuration.ArithmeticMode),
                    result.FirstVerifiedObservationSeconds, result.DrainAfterObservationSeconds,
                    native_metrics = kernel.NativeMetrics,
                    conversion = kernel.NativeConversion,
                    timing_scope = "local-worker-observation-not-global-first-collision",
                }, settings.RunnerVersion));
            var manifest = new { schema_version = "1.0.0", runner_version = settings.RunnerVersion,
                experiment_id = settings.ExperimentId, complete = true, result_sha256 = Hash(resultBytes),
                configuration_hash = configuration.ConfigurationHash.Value, selected_policy_sha256 = settings.ExpectedPolicySha256,
                logical_signature = result.LogicalSignature };
            var manifestBytes = ExperimentOutputJson.Serialize(manifest, settings.RunnerVersion);
            if (settings.RunnerVersion == ExperimentOutputJson.PilotVersion)
            {
                // Pilot observations are evidence, not reproducible logical bytes.
                // Bind them without changing historical smoke manifest identities.
                var bound = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(manifestBytes)!;
                bound["runtime_sha256"] = JsonSerializer.SerializeToElement(Hash(runtimeBytes));
                bound["pilot_observation_sha256"] = JsonSerializer.SerializeToElement(HashFile(Path.Combine(output, "pilot-observation.json")));
                bound["context_sha256"] = JsonSerializer.SerializeToElement(HashFile(contextPath));
                manifestBytes = ExperimentOutputJson.Serialize(bound, settings.RunnerVersion);
            }
            AtomicWrite(Path.Combine(output, "manifest.json"), manifestBytes);
            var manifestHash = Hash(manifestBytes);
            AtomicWrite(Path.Combine(output, "manifest.sha256"), Encoding.ASCII.GetBytes(manifestHash + "  manifest.json\n"));
            var bytes = Directory.GetFiles(output).Sum(path => new FileInfo(path).Length);
            return new(manifestHash, result.LogicalSignature, result.DiscreteLog?.ToString(CultureInfo.InvariantCulture),
                verified, result.Metrics, bytes);
        }
        finally { if (durable is not null) await durable.DisposeAsync().ConfigureAwait(false); }
    }

    private static BigInteger Parse(JsonElement element, string name) =>
        BigInteger.Parse(element.GetProperty(name).GetString() ?? throw new InvalidDataException($"{name} missing."), CultureInfo.InvariantCulture);
    private static string HashFile(string path) => Hash(File.ReadAllBytes(path));
    private static string Hash(byte[] bytes) => "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static void AtomicWrite(string path, byte[] bytes)
    {
        var temporary = path + ".tmp";
        File.WriteAllBytes(temporary, bytes);
        File.Move(temporary, path, true);
    }
}
