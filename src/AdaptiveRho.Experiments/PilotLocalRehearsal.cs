using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Parallel;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Experiments;

/// <summary>Real math/controller rehearsal on explicitly marked calibration data.
/// Never an AWS execution host or a way to run the scientific holdout locally.</summary>
public static class PilotLocalRehearsal
{
    public static async Task<int> RunAsync(string planPath, string projectRoot, CancellationToken token = default)
        => await RunBoundedAsync(planPath, projectRoot, "calibration", 20, 30,
            "local-rehearsal", "local-rehearsal-results.json", "local_rehearsal_not_aws", token).ConfigureAwait(false);

    /// <summary>Cloud-hosted pilot shard. The caller must already have pinned and
    /// materialized the immutable holdout plan. This method has no AWS SDK,
    /// dispatch, acceptance or callback authority.</summary>
    public static async Task<int> RunPilotShardAsync(string planPath, string workspace, int shard,
        CancellationToken token = default)
    {
        if (shard is < 0 or > 1) throw new InvalidDataException("Pilot shard must be zero or one.");
        return await RunBoundedAsync(planPath, workspace, "pilot_holdout", 44, 120,
            $"pilot-shard-{shard}", $"pilot-shard-{shard}-results.json", "bounded_pilot_worker_not_accepted", token).ConfigureAwait(false);
    }

    private static async Task<int> RunBoundedAsync(string planPath, string projectRoot, string dataRole,
        int maximumUnits, int unitDeadlineSeconds, string receiptDirectory, string aggregateName,
        string executionEnvironment, CancellationToken token)
    {
        var directory = Path.GetDirectoryName(Path.GetFullPath(planPath))!;
        var artifactRoot = Path.GetFullPath(Path.Combine(projectRoot, "artifacts")) + Path.DirectorySeparatorChar;
        if (!directory.StartsWith(artifactRoot, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Rehearsal must remain in artifacts.");
        var planBytes = File.ReadAllBytes(planPath);
        var planHash = Hash(planBytes);
        using var document = JsonDocument.Parse(planBytes);
        var units = document.RootElement.EnumerateArray().ToArray();
        if (units.Length is < 1 || units.Length > maximumUnits || units.Any(u => u.GetProperty("data_role").GetString() != dataRole))
            throw new InvalidDataException("Plan differs from the bounded runner role/unit envelope.");
        var outputs = new List<object>();
        foreach (var unit in units)
        {
            token.ThrowIfCancellationRequested();
            var unitTimer = Stopwatch.StartNew();
            var unitId = unit.GetProperty("unit_id").GetString()!;
            var settingsPath = Safe(directory, unit.GetProperty("settings_path").GetString()!);
            if (Hash(File.ReadAllBytes(settingsPath)) != unit.GetProperty("settings_sha256").GetString()) throw new InvalidDataException("Settings integrity mismatch.");
            var settings = DistinguishedPointExperimentSettings.Load(settingsPath);
            if (settings.RunnerVersion != ExperimentOutputJson.PilotVersion || settings.ExperimentId != unitId)
                throw new InvalidDataException("Rehearsal settings identity mismatch.");
            var contextPath = Safe(projectRoot, settings.ContextPath);
            var policyPath = Safe(projectRoot, settings.SelectedPolicyPath);
            if (!contextPath.StartsWith(artifactRoot, StringComparison.OrdinalIgnoreCase) ||
                !policyPath.StartsWith(artifactRoot, StringComparison.OrdinalIgnoreCase) ||
                Hash(File.ReadAllBytes(policyPath)) != settings.ExpectedPolicySha256 ||
                Hash(File.ReadAllBytes(contextPath)) != unit.GetProperty("lineage").GetProperty("context_sha256").GetString())
                throw new InvalidDataException("Rehearsal input integrity mismatch.");
            var resultRoot = Path.Combine(directory, receiptDirectory, unitId);
            var completedPath = Path.Combine(resultRoot, "outcome.json");
            var completedHashPath = Path.Combine(resultRoot, "outcome.sha256");
            if (Directory.Exists(resultRoot))
            {
                if (!File.Exists(completedPath) || !File.Exists(completedHashPath))
                    throw new InvalidOperationException("Unresolved rehearsal intent requires reconciliation; no automatic redispatch.");
                var completedBytes = File.ReadAllBytes(completedPath);
                if (Hash(completedBytes) != File.ReadAllText(completedHashPath)) throw new InvalidDataException("Completed receipt corrupted.");
                using var completed = JsonDocument.Parse(completedBytes);
                var savedRow = completed.RootElement;
                if (savedRow.GetProperty("schema_version").GetString() != "pilot-local-outcome.1" ||
                    savedRow.GetProperty("unit_id").GetString() != unitId || savedRow.GetProperty("series_plan_hash").GetString() != planHash ||
                    savedRow.GetProperty("settings_sha256").GetString() != unit.GetProperty("settings_sha256").GetString())
                    throw new InvalidDataException("Completed receipt belongs to another immutable unit.");
                outputs.Add(savedRow.Clone());
                continue;
            }
            using var context = JsonDocument.Parse(File.ReadAllText(contextPath));
            var c = context.RootElement;
            var curve = new ShortWeierstrassCurve(new PrimeModulus(Number(c, "modulus")), Number(c, "a"), Number(c, "b"), new FullCurveOrder(Number(c, "full_curve_order")));
            var generator = c.GetProperty("generator"); var targetJson = c.GetProperty("target");
            var group = new PrimeSubgroup(curve, curve.Point(Number(generator, "x"), Number(generator, "y")), new SubgroupOrder(Number(c, "subgroup_order")));
            var target = curve.Point(Number(targetJson, "x"), Number(targetJson, "y"));
            using var policy = JsonDocument.Parse(File.ReadAllText(policyPath));
            var config = WalkConfigurationJson.Load(policy.RootElement.GetProperty("walk_configuration").GetRawText(), curve);
            var kernel = new RAddingWalkKernel(group, target, config);
            PilotPolicyBinding.Validate(policy.RootElement, kernel);
            var scope = new DistinguishedPointScope(new(unitId), config.ContextId, config.CurveId, config.SubgroupId, config.ConfigurationHash);
            var search = new DistinguishedSearchSettings(1, settings.WalkCount, settings.DistinguishedBits, settings.MaxSegmentSteps,
                settings.BatchSize, settings.QueueCapacity, TimeSpan.FromMilliseconds(settings.LeaseMilliseconds), settings.MaxLeaseAttempts)
                { PairedStartSeed = settings.PairedStartSeed };
            var setupSeconds = unitTimer.Elapsed.TotalSeconds;
            var timer = Stopwatch.StartNew();
            var points = new ObservedStore(new InMemoryDistinguishedPointStore(group, target), group, target, timer);
            Directory.CreateDirectory(resultRoot);
            var metrics = new List<DistinguishedSearchMetrics>();
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            deadline.CancelAfter(TimeSpan.FromSeconds(unitDeadlineSeconds));
            var status = "success";
            var adaptive = unit.GetProperty("requires_adaptive_session").GetBoolean();
            try
            {
                if (!adaptive)
                {
                    var result = await new ParallelDistinguishedSearchEngine(kernel, scope, search with { WorkerCount = 2 }, points).RunAsync(deadline.Token).ConfigureAwait(false);
                    metrics.Add(result.Metrics);
                }
                else
                {
                    var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                    var parameters = new ControllerParameters(search.DistinguishedBits, search.BatchSize, 2, 2, 3,
                        config.ConfigurationHash.Value, "epoch-0", unitId);
                    var plan = new BoundedEpochPlan("14B.epoch-plan.2", unitId, parameters, 2, 2, 3, now + 30);
                    var stateStore = new LocalAdaptiveSessionStore(resultRoot, unitId);
                    stateStore.Create(AdaptiveCampaignSession.Create(plan, new(MinimumDistinguishedBits: 1, MaximumWorkers: 2),
                        1_000_000, 100, telemetryPolicy: new(1000)));
                    var results = await new AdaptiveScientificLocalRunner(stateStore, () => DateTimeOffset.UtcNow.ToUnixTimeSeconds()).DrainObservedEpochAsync(
                        (campaign, ticket, publish, ct) => BoundedPartitionSearch.RunWithProgressAsync(campaign, ticket.Token, ticket.Fence,
                            kernel, scope, search, points, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), publish, TimeSpan.FromSeconds(5), 8, cancellationToken: ct),
                        r => { if (r.Search.DiscreteLog is { } k && !curve.Multiply(group.Generator, k).Equals(target)) throw new InvalidDataException("Invalid result."); },
                        () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), _ => .0001m, deadline.Token).ConfigureAwait(false);
                    metrics.AddRange(results.Where(r => r.Result is not null).Select(r => r.Result!.Search.Metrics));
                    if (results.Any(r => r.Failed) || stateStore.Read().Campaign.ActiveReservations != 0 || results.Length != 2) status = "error";
                }
                if (points.AcceptedDiscreteLog is null && status != "error") status = "work_limit";
            }
            catch (OperationCanceledException) when (!token.IsCancellationRequested) { status = "timeout"; }
            timer.Stop();
            unitTimer.Stop();
            var row = new { schema_version = "pilot-local-outcome.1", unit_id = unitId, series_plan_hash = planHash,
                settings_sha256 = unit.GetProperty("settings_sha256").GetString(),
                data_role = dataRole, context_id = config.ContextId.Value, r = config.R,
                paired_seed = settings.PairedStartSeed, method = unit.GetProperty("method").GetString(), status,
                verified = points.AcceptedDiscreteLog is not null && status == "success", discrete_log = points.AcceptedDiscreteLog?.ToString(CultureInfo.InvariantCulture),
                first_verified_seconds = status == "success" ? points.FirstVerifiedSeconds : null,
                deadline_seconds = unitDeadlineSeconds, wall_seconds = timer.Elapsed.TotalSeconds, logical_steps = metrics.Sum(m => m.Steps),
                setup_seconds = setupSeconds, unit_wall_seconds = unitTimer.Elapsed.TotalSeconds,
                drain_after_verification_seconds = points.FirstVerifiedSeconds is { } first ? Math.Max(0, timer.Elapsed.TotalSeconds - first) : (double?)null,
                wall_timing_scope = "search_and_controller_only; unit_wall_includes_input_validation_and_kernel_setup; artifact_write_excluded",
                workload_hash = ControllerIdentity.Hash(unit.GetProperty("workload_hash").GetString() + $"|{dataRole}-deadline-{unitDeadlineSeconds}"), lineage = unit.GetProperty("lineage").Clone(),
                native_metrics = kernel.NativeMetrics, conversion = kernel.NativeConversion, execution_environment = executionEnvironment,
                cost_note = "worker observation is not delayed AWS billing" };
            var bytes = JsonSerializer.SerializeToUtf8Bytes(row, JsonOptions.Indented);
            using (var file = new FileStream(Path.Combine(resultRoot, "outcome.json"), FileMode.CreateNew)) await file.WriteAsync(bytes, token).ConfigureAwait(false);
            using (var file = new StreamWriter(new FileStream(completedHashPath, FileMode.CreateNew)))
                await file.WriteAsync(Hash(bytes)).ConfigureAwait(false);
            outputs.Add(row);
        }
        var aggregatePath = Path.Combine(directory, aggregateName);
        var aggregateBytes = JsonSerializer.SerializeToUtf8Bytes(outputs, JsonOptions.Indented);
        if (File.Exists(aggregatePath))
        {
            if (Hash(File.ReadAllBytes(aggregatePath)) != Hash(aggregateBytes)) throw new InvalidDataException("Aggregate differs from completed receipts.");
        }
        else using (var file = new FileStream(aggregatePath, FileMode.CreateNew))
            await file.WriteAsync(aggregateBytes, token).ConfigureAwait(false);
        return outputs.Count;
    }

    private static BigInteger Number(JsonElement e, string key) => BigInteger.Parse(e.GetProperty(key).GetString()!, CultureInfo.InvariantCulture);
    private static string Hash(byte[] bytes) => "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static string Safe(string root, string relative)
    {
        var resolved = Path.GetFullPath(Path.Combine(root, relative));
        if (!resolved.StartsWith(Path.GetFullPath(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Path escaped artifact root.");
        return resolved;
    }

    private sealed class ObservedStore(IDistinguishedPointStore inner, PrimeSubgroup group, WeierstrassPoint target, Stopwatch timer) : IDistinguishedPointStore
    {
        private long _firstTicks;
        public int StoredPointCount => inner.StoredPointCount;
        public BigInteger? AcceptedDiscreteLog => inner.AcceptedDiscreteLog;
        public double? FirstVerifiedSeconds => Interlocked.Read(ref _firstTicks) == 0 ? null : Interlocked.Read(ref _firstTicks)/(double)Stopwatch.Frequency;
        public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken ct)
        {
            var result = await inner.SubmitAsync(batch, ct).ConfigureAwait(false);
            if (Interlocked.Read(ref _firstTicks) == 0 && inner.AcceptedDiscreteLog is { } k)
            {
                if (!group.Curve.Multiply(group.Generator, k).Equals(target)) throw new InvalidDataException("Independent answer verification failed.");
                Interlocked.CompareExchange(ref _firstTicks, Math.Max(1, timer.ElapsedTicks), 0);
            }
            return result;
        }
    }
}
