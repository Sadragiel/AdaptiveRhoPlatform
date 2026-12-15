using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Experiments;

public enum CandidateFamily { Random, Structured }
public enum DatasetSplit { Train, Validation, Test }
public enum ContextMode { Weierstrass, EdwardsConvertible, Mixed }

public sealed record CandidateGenerationSettings
{
    [JsonPropertyName("schema_version")] public string SchemaVersion { get; init; } = "1.0.0";
    [JsonPropertyName("generator_version")] public string GeneratorVersion { get; init; } = "step06.1";
    [JsonPropertyName("experiment_id")] public string ExperimentId { get; init; } = "step06";
    [JsonPropertyName("root_seed")] public ulong RootSeed { get; init; }
    [JsonPropertyName("context_count")] public int ContextCount { get; init; }
    [JsonPropertyName("minimum_field_bits")] public int MinimumFieldBits { get; init; }
    [JsonPropertyName("maximum_field_bits")] public int MaximumFieldBits { get; init; }
    [JsonPropertyName("minimum_subgroup_bits"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public int? MinimumSubgroupBits { get; init; }
    [JsonPropertyName("maximum_subgroup_bits"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public int? MaximumSubgroupBits { get; init; }
    [JsonPropertyName("context_mode")] public string ContextModeName { get; init; } = "mixed";
    [JsonPropertyName("r_values")] public int[] RValues { get; init; } = [8, 16, 32, 64];
    [JsonPropertyName("pool_size_per_context_per_r")] public int PoolSizePerContextPerR { get; init; }
    [JsonPropertyName("families")] public string[] FamilyNames { get; init; } = ["random", "structured"];
    [JsonPropertyName("reject_inverse_pairs")] public bool RejectInversePairs { get; init; } = true;
    [JsonPropertyName("short_cycle_bound")] public int ShortCycleBound { get; init; }
    [JsonPropertyName("output_root")] public string OutputRoot { get; init; } = "artifacts/generated/step06";

    [JsonIgnore]
    public ContextMode Mode => ContextModeName switch
    {
        "weierstrass" => ContextMode.Weierstrass,
        "edwards_convertible" => ContextMode.EdwardsConvertible,
        "mixed" => ContextMode.Mixed,
        _ => throw new InvalidDataException("context_mode must be weierstrass, edwards_convertible, or mixed."),
    };

    [JsonIgnore]
    public CandidateFamily[] Families => FamilyNames.Select(name => name switch
    {
        "random" => CandidateFamily.Random,
        "structured" => CandidateFamily.Structured,
        _ => throw new InvalidDataException($"Unknown candidate family '{name}'."),
    }).Distinct().ToArray();

    public CandidateGenerationSettings Validate()
    {
        if (SchemaVersion != "1.0.0") throw new NotSupportedException("Only generation schema 1.0.0 is supported.");
        if (GeneratorVersion is not ("step06.1" or "pilot-contexts.1" or "chapter4-contexts.1")) throw new NotSupportedException("Unsupported candidate generator version.");
        if (GeneratorVersion == "pilot-contexts.1" && (ContextCount is < 20 or > 80 || ContextCount % 20 != 0 ||
            MaximumFieldBits > 13 || PoolSizePerContextPerR > 16 || RValues.Length > 2 || RValues.Any(r => r is not (8 or 16))))
            throw new InvalidDataException("Pilot generation requires bounded 20-context blocks, at most 13-bit fields and r=8/16.");
        if (GeneratorVersion == "pilot-contexts.1" && (MinimumSubgroupBits is null or < 5 || MaximumSubgroupBits is null or > 13 ||
            MinimumSubgroupBits > MaximumSubgroupBits || MinimumSubgroupBits > MaximumFieldBits))
            throw new InvalidDataException("Pilot requires an explicit feasible subgroup bit range.");
        if (GeneratorVersion == "chapter4-contexts.1" &&
            (ContextCount is not (40 or 5000) || MinimumFieldBits != 12 || MaximumFieldBits != 13 ||
             Mode != ContextMode.Mixed || RValues is not [8, 16, 32] || PoolSizePerContextPerR != 32 ||
             !RejectInversePairs || ShortCycleBound != 0))
            throw new InvalidDataException("Expected the frozen Chapter 4 context protocol.");
        if (GeneratorVersion != "pilot-contexts.1" && (MinimumSubgroupBits is not null || MaximumSubgroupBits is not null))
            throw new InvalidDataException("Subgroup bit filters require the pilot generator identity.");
        if (ContextCount < 1) throw new InvalidDataException("context_count must be positive.");
        if (MinimumFieldBits < 8 || MaximumFieldBits > 20 || MinimumFieldBits > MaximumFieldBits)
            throw new InvalidDataException("Exact local generation supports field-bit ranges within [8,20].");
        if (PoolSizePerContextPerR < 1) throw new InvalidDataException("pool size must be positive.");
        if (RValues.Length == 0 || RValues.Any(r => r is not (8 or 16 or 32 or 64)))
            throw new InvalidDataException("r_values may contain only 8, 16, 32, and 64.");
        if (Families.Length == 0) throw new InvalidDataException("At least one family is required.");
        if (ShortCycleBound is < 0 or > 4) throw new InvalidDataException("short_cycle_bound must be in [0,4].");
        if (string.IsNullOrWhiteSpace(OutputRoot) || Path.IsPathFullyQualified(OutputRoot) ||
            OutputRoot.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).Contains("..", StringComparer.Ordinal))
            throw new InvalidDataException("output_root must be a non-empty project-relative path.");
        _ = Mode;
        return this;
    }

    public static CandidateGenerationSettings Load(string path) =>
        (JsonSerializer.Deserialize<CandidateGenerationSettings>(File.ReadAllText(path), JsonOptions.Strict)
         ?? throw new InvalidDataException("Generation config is empty.")).Validate();
}

public sealed record GeneratedContext(
    int Index, ContextId ContextId, CurveId CurveId, SubgroupId SubgroupId,
    ShortWeierstrassCurve Curve, PrimeSubgroup Subgroup, BigInteger HiddenScalar,
    WeierstrassPoint Target, DatasetSplit Split, ulong Seed, bool EdwardsConvertible);

public sealed record GeneratedCandidate(CandidateFamily Family, WalkConfiguration Configuration);

public sealed class RejectionCounters
{
    private readonly Dictionary<string, long> _counts = new(StringComparer.Ordinal);
    public IReadOnlyDictionary<string, long> Counts => _counts;
    public void Add(string reason) => _counts[reason] = _counts.GetValueOrDefault(reason) + 1;
}

public static class DeterministicContextGenerator
{
    public static GeneratedContext Generate(CandidateGenerationSettings settings, int index)
    {
        settings.Validate();
        if (index < 0 || index >= settings.ContextCount) throw new ArgumentOutOfRangeException(nameof(index));
        var seed = DeriveSeed(settings.RootSeed, "context", index);
        var random = Random(seed);
        var bits = settings.MinimumFieldBits + index % (settings.MaximumFieldBits - settings.MinimumFieldBits + 1);
        var chapter4 = settings.GeneratorVersion == "chapter4-contexts.1";
        // Each split cycle contains every field-size and curve-mode combination.
        var direct = settings.Mode == ContextMode.EdwardsConvertible ||
            settings.Mode == ContextMode.Mixed && (chapter4 ? index / 2 % 2 : index % 2) == 1;
        var contextId = new ContextId($"ctx-{settings.RootSeed:x16}-{index:D6}");
        var curveId = new CurveId($"curve-{settings.RootSeed:x16}-{index:D6}");
        var subgroupId = new SubgroupId($"subgroup-{settings.RootSeed:x16}-{index:D6}");
        var metadata = new ConversionContextMetadata(contextId, curveId, subgroupId);
        var maximumR = settings.RValues.Max();
        var minimumSubgroupOrder = settings.RejectInversePairs ? 2 * maximumR + 3 : maximumR + 2;

        for (var attempt = 0; attempt < 4096; attempt++)
        {
            var modulus = NextPrime(bits, random);
            ShortWeierstrassCurve uncounted;
            if (direct)
            {
                uncounted = DirectConvertibleContextGenerator.Generate(modulus, metadata, random).Weierstrass;
            }
            else
            {
                try { uncounted = new ShortWeierstrassCurve(modulus, random.NextBigInteger(modulus.Value), random.NextBigInteger(modulus.Value)); }
                catch (ArgumentException) { continue; }
            }

            var fullOrderValue = CountPoints(uncounted);
            var factor = LargestUsablePrimeFactor(fullOrderValue, minimumSubgroupOrder);
            if (factor is null) continue;
            if (settings.MinimumSubgroupBits is { } minBits && factor.Value.GetBitLength() < minBits ||
                settings.MaximumSubgroupBits is { } maxBits && factor.Value.GetBitLength() > maxBits) continue;
            var curve = new ShortWeierstrassCurve(modulus, uncounted.A.Value, uncounted.B.Value, new FullCurveOrder(fullOrderValue));
            if (direct && CurveModelConverter.Analyze(curve, metadata).State != CurveConversionState.DirectBirational) continue;
            var cofactor = fullOrderValue / factor.Value;
            var generator = FindGenerator(curve, factor.Value, cofactor, random);
            if (generator is null) continue;
            var subgroup = new PrimeSubgroup(curve, generator, new SubgroupOrder(factor.Value));
            var hidden = random.NextBigInteger(factor.Value - 1) + 1;
            var target = curve.Multiply(generator, hidden);
            var splitIndex = (chapter4 ? index / 4 : index) % 10;
            var split = settings.GeneratorVersion == "pilot-contexts.1"
                ? (index % 20 < 12 ? DatasetSplit.Train : index % 20 < 16 ? DatasetSplit.Validation : DatasetSplit.Test)
                : (splitIndex < 8 ? DatasetSplit.Train : splitIndex == 8 ? DatasetSplit.Validation : DatasetSplit.Test);
            return new GeneratedContext(index, contextId, curveId, subgroupId, curve, subgroup, hidden, target, split, seed, direct);
        }
        throw new InvalidOperationException($"Unable to generate context {index} within the deterministic attempt limit.");
    }

    private static PrimeModulus NextPrime(int bits, Sha256CounterRandomSource random)
    {
        var lower = BigInteger.One << (bits - 1);
        var width = BigInteger.One << (bits - 1);
        var value = lower + random.NextBigInteger(width);
        value |= 1;
        while (value < lower + width)
        {
            if (value > 3 && PrimeModulus.IsPrime(value)) return new PrimeModulus(value);
            value += 2;
        }
        for (value = lower | 1; value < lower + width; value += 2)
            if (value > 3 && PrimeModulus.IsPrime(value)) return new PrimeModulus(value);
        throw new InvalidOperationException("No prime found in requested bit range.");
    }

    public static BigInteger CountPoints(ShortWeierstrassCurve curve)
    {
        var count = BigInteger.One;
        var p = curve.Modulus.Value;
        for (var xValue = BigInteger.Zero; xValue < p; xValue++)
        {
            var x = new FieldElement(xValue, curve.Modulus);
            var rhs = x.Pow(3) + curve.A * x + curve.B;
            if (rhs.IsZero) count++;
            else if (BigInteger.ModPow(rhs.Value, (p - 1) / 2, p) == 1) count += 2;
        }
        return count;
    }

    private static BigInteger? LargestUsablePrimeFactor(BigInteger value, int minimum)
    {
        var factors = new List<(BigInteger Prime, int Exponent)>();
        var remaining = value;
        for (var divisor = new BigInteger(2); divisor * divisor <= remaining; divisor++)
        {
            if (remaining % divisor != 0) continue;
            var exponent = 0;
            while (remaining % divisor == 0) { remaining /= divisor; exponent++; }
            factors.Add((divisor, exponent));
        }
        if (remaining > 1) factors.Add((remaining, 1));
        return factors.Where(item => item.Exponent == 1 && item.Prime >= minimum).Select(item => (BigInteger?)item.Prime).Max();
    }

    private static WeierstrassPoint? FindGenerator(ShortWeierstrassCurve curve, BigInteger order, BigInteger cofactor, Sha256CounterRandomSource random)
    {
        for (var attempt = 0; attempt < 1024; attempt++)
        {
            var x = new FieldElement(random.NextBigInteger(curve.Modulus.Value), curve.Modulus);
            var rhs = x.Pow(3) + curve.A * x + curve.B;
            if (!rhs.TrySquareRoot(out var y)) continue;
            var point = curve.Multiply(curve.Point(x.Value, y.Value), cofactor);
            if (!point.IsIdentity && curve.Multiply(point, order).IsIdentity) return point;
        }
        return null;
    }

    internal static ulong DeriveSeed(ulong root, params object[] path)
    {
        var text = root.ToString(CultureInfo.InvariantCulture) + ":" + string.Join(":", path);
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(text));
        return BitConverter.ToUInt64(digest, 0);
    }

    internal static Sha256CounterRandomSource Random(ulong seed) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes(seed.ToString(CultureInfo.InvariantCulture))));
}

public static class CandidatePoolGenerator
{
    public static IReadOnlyList<GeneratedCandidate> Generate(
        CandidateGenerationSettings settings, GeneratedContext context, RejectionCounters rejections)
    {
        var result = new List<GeneratedCandidate>();
        var hashes = new HashSet<string>(StringComparer.Ordinal);
        foreach (var r in settings.RValues.Order())
        for (var ordinal = 0; ordinal < settings.PoolSizePerContextPerR; ordinal++)
        {
            var family = settings.Families[ordinal % settings.Families.Length];
            GeneratedCandidate? accepted = null;
            for (var candidateAttempt = 0; candidateAttempt < 256 && accepted is null; candidateAttempt++)
            {
                var candidateSeed = DeterministicContextGenerator.DeriveSeed(settings.RootSeed, "candidate", context.Index, r, ordinal, candidateAttempt, family);
                var random = DeterministicContextGenerator.Random(candidateSeed);
                var steps = BuildSteps(context, r, ordinal + candidateAttempt, family, random, settings, rejections);
                try
                {
                    var id = new CandidateId($"cand-{settings.RootSeed:x16}-{context.Index:D6}-r{r:D2}-{ordinal:D6}");
                    var configuration = WalkConfiguration.Create(id, context.ContextId, context.CurveId, context.SubgroupId,
                        WalkPartition.Sha256PointModR, WalkArithmeticMode.AffineWeierstrass, candidateSeed,
                        steps, null, new WalkFeatureFlags(RejectInversePairs: settings.RejectInversePairs, ShortCycleBound: settings.ShortCycleBound),
                        new WalkRestartPolicy(1_000_000, 4));
                    _ = new RAddingWalkKernel(context.Subgroup, context.Target, configuration);
                    if (!hashes.Add(configuration.ConfigurationHash.Value)) { rejections.Add("duplicate_configuration"); continue; }
                    accepted = new GeneratedCandidate(family, configuration);
                }
                catch (ArgumentException) { rejections.Add("configuration_constraint"); }
            }
            result.Add(accepted ?? throw new InvalidOperationException($"Could not generate candidate r={r}, ordinal={ordinal}."));
        }
        return result;
    }

    private static WalkIncrement[] BuildSteps(GeneratedContext context, int r, int salt, CandidateFamily family,
        Sha256CounterRandomSource random, CandidateGenerationSettings settings, RejectionCounters rejections)
    {
        var q = context.Subgroup.Order.Value;
        var accepted = new List<WalkIncrement>(r);
        var points = new HashSet<string>(StringComparer.Ordinal);
        for (var index = 0; index < r; index++)
        {
            var found = false;
            for (var attempt = 0; attempt < 4096 && !found; attempt++)
            {
                BigInteger alpha;
                BigInteger beta;
                if (family == CandidateFamily.Random)
                {
                    alpha = random.NextBigInteger(q);
                    beta = random.NextBigInteger(q);
                }
                else
                {
                    // Structured candidates deliberately cover the first r nonzero
                    // subgroup scalars.  Different salts change the coefficient
                    // decomposition without changing that balanced point coverage.
                    var scalar = new BigInteger(index + 1);
                    beta = Mod((index + 1) * (salt + 1 + attempt), q);
                    alpha = Mod(scalar - context.HiddenScalar * beta, q);
                }
                if (alpha.IsZero && beta.IsZero) { rejections.Add("zero_coefficients"); continue; }
                var point = context.Curve.Add(context.Curve.Multiply(context.Subgroup.Generator, alpha), context.Curve.Multiply(context.Target, beta));
                if (point.IsIdentity) { rejections.Add("identity_increment"); continue; }
                var key = $"{point.X.Value}:{point.Y.Value}";
                if (!points.Add(key)) { rejections.Add("duplicate_increment"); continue; }
                if (settings.RejectInversePairs && accepted.Any(item => context.Curve.Add(item.Point, point).IsIdentity))
                { points.Remove(key); rejections.Add("inverse_pair"); continue; }
                accepted.Add(new WalkIncrement(alpha, beta, point));
                found = true;
            }
            if (!found) throw new InvalidOperationException("Increment rejection limit reached.");
        }
        return accepted.OrderBy(item => item.Alpha).ThenBy(item => item.Beta)
            .ThenBy(item => item.Point.X.Value).ThenBy(item => item.Point.Y.Value).ToArray();
    }

    public static void IndependentlyValidate(GeneratedContext context, GeneratedCandidate candidate)
    {
        if (candidate.Configuration.ContextId != context.ContextId) throw new InvalidDataException("Context mismatch.");
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var step in candidate.Configuration.Increments)
        {
            if (step.Alpha.IsZero && step.Beta.IsZero) throw new InvalidDataException("Zero coefficient pair.");
            var expected = context.Curve.Add(context.Curve.Multiply(context.Subgroup.Generator, step.Alpha), context.Curve.Multiply(context.Target, step.Beta));
            if (!expected.Equals(step.Point)) throw new InvalidDataException("Increment reconstruction failed.");
            if (!context.Subgroup.Contains(step.Point)) throw new InvalidDataException("Increment outside subgroup.");
            if (!seen.Add($"{step.Point.X.Value}:{step.Point.Y.Value}")) throw new InvalidDataException("Duplicate increment.");
        }
    }

    private static BigInteger Mod(BigInteger value, BigInteger modulus) => (value % modulus + modulus) % modulus;
}

public sealed record GenerationRunSummary(
    string ConfigurationHash, string ManifestHash, int CompletedContexts, int CandidateRows,
    IReadOnlyDictionary<string, int> SplitCounts, IReadOnlyDictionary<string, int> FamilyCounts,
    IReadOnlyDictionary<string, long> Rejections, long ByteLength, bool IsComplete);

public static class CandidateArtifactGenerator
{
    public static GenerationRunSummary Run(CandidateGenerationSettings settings, string projectRoot, int? maximumContexts = null)
    {
        settings.Validate();
        var output = Path.GetFullPath(Path.Combine(projectRoot, settings.OutputRoot));
        var allowedRoot = Path.GetFullPath(Path.Combine(projectRoot, "artifacts")) + Path.DirectorySeparatorChar;
        if (!output.StartsWith(allowedRoot, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Output must remain under project artifacts/.");
        Directory.CreateDirectory(Path.Combine(output, "contexts"));
        Directory.CreateDirectory(Path.Combine(output, "candidates"));
        Directory.CreateDirectory(Path.Combine(output, "resume"));
        var configHash = Sha256(JsonSerializer.SerializeToUtf8Bytes(settings, JsonOptions.Compact));
        var remaining = maximumContexts ?? int.MaxValue;
        for (var index = 0; index < settings.ContextCount && remaining > 0; index++)
        {
            var markerPath = Path.Combine(output, "resume", $"{index:D6}.complete.json");
            if (File.Exists(markerPath)) { ValidateMarker(output, markerPath, configHash); continue; }
            var context = DeterministicContextGenerator.Generate(settings, index);
            var rejections = new RejectionCounters();
            var candidates = CandidatePoolGenerator.Generate(settings, context, rejections);
            foreach (var candidate in candidates) CandidatePoolGenerator.IndependentlyValidate(context, candidate);
            var contextRelative = $"contexts/{index:D6}.json";
            var candidateRelative = $"candidates/{index:D6}.jsonl";
            var contextBytes = JsonSerializer.SerializeToUtf8Bytes(ContextDocument(context, settings), JsonOptions.Indented);
            var candidateBytes = Encoding.UTF8.GetBytes(string.Join("\n", candidates.Select(c => JsonSerializer.Serialize(CandidateDocument(context, c), JsonOptions.Compact))) + "\n");
            AtomicWrite(Path.Combine(output, contextRelative), contextBytes);
            AtomicWrite(Path.Combine(output, candidateRelative), candidateBytes);
            var marker = new
            {
                schema_version = "1.0.0", configuration_hash = configHash, context_index = index,
                context_path = contextRelative, context_sha256 = Sha256(contextBytes),
                candidate_path = candidateRelative, candidate_sha256 = Sha256(candidateBytes),
                candidate_count = candidates.Count, rejections = rejections.Counts
            };
            AtomicWrite(markerPath, JsonSerializer.SerializeToUtf8Bytes(marker, JsonOptions.Indented));
            remaining--;
        }
        return BuildManifest(settings, output, configHash);
    }

    public static long EstimateMaximumBytes(CandidateGenerationSettings settings)
    {
        settings.Validate();
        var perContext = 4096L;
        foreach (var r in settings.RValues) perContext += settings.PoolSizePerContextPerR * (1536L + r * 192L);
        return checked(settings.ContextCount * perContext + 65_536L);
    }

    private static GenerationRunSummary BuildManifest(CandidateGenerationSettings settings, string output, string configHash)
    {
        var markers = Directory.GetFiles(Path.Combine(output, "resume"), "*.complete.json").Order().ToArray();
        var entries = new List<object>();
        var splitCounts = new Dictionary<string, int>();
        var familyCounts = new Dictionary<string, int>();
        var rejections = new Dictionary<string, long>();
        var rows = 0;
        long bytes = 0;
        foreach (var markerPath in markers)
        {
            ValidateMarker(output, markerPath, configHash);
            using var marker = JsonDocument.Parse(File.ReadAllBytes(markerPath));
            var root = marker.RootElement;
            var contextPath = root.GetProperty("context_path").GetString()!;
            var candidatePath = root.GetProperty("candidate_path").GetString()!;
            using var context = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(output, contextPath)));
            var split = context.RootElement.GetProperty("split").GetString()!;
            splitCounts[split] = splitCounts.GetValueOrDefault(split) + 1;
            foreach (var line in File.ReadLines(Path.Combine(output, candidatePath)).Where(line => !string.IsNullOrWhiteSpace(line)))
            {
                using var candidate = JsonDocument.Parse(line);
                var family = candidate.RootElement.GetProperty("family").GetString()!;
                familyCounts[family] = familyCounts.GetValueOrDefault(family) + 1;
                if (candidate.RootElement.GetProperty("split").GetString() != split) throw new InvalidDataException("Split leakage detected.");
                rows++;
            }
            foreach (var item in root.GetProperty("rejections").EnumerateObject()) rejections[item.Name] = rejections.GetValueOrDefault(item.Name) + item.Value.GetInt64();
            bytes += new FileInfo(Path.Combine(output, contextPath)).Length + new FileInfo(Path.Combine(output, candidatePath)).Length + new FileInfo(markerPath).Length;
            entries.Add(new { context_index = root.GetProperty("context_index").GetInt32(), context_path = contextPath,
                context_sha256 = root.GetProperty("context_sha256").GetString(), candidate_path = candidatePath,
                candidate_sha256 = root.GetProperty("candidate_sha256").GetString(), candidate_count = root.GetProperty("candidate_count").GetInt32() });
        }
        var complete = markers.Length == settings.ContextCount;
        var manifest = new { schema_version = "1.0.0", experiment_id = settings.ExperimentId, configuration_hash = configHash,
            complete, expected_contexts = settings.ContextCount, completed_contexts = markers.Length, candidate_rows = rows,
            split_context_counts = splitCounts, family_candidate_counts = familyCounts, rejection_counts = rejections, entries };
        var bytesValue = JsonSerializer.SerializeToUtf8Bytes(manifest, JsonOptions.Indented);
        if (settings.GeneratorVersion == "pilot-contexts.1")
        {
            var versioned = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(bytesValue)!;
            versioned["generator_version"] = JsonSerializer.SerializeToElement(settings.GeneratorVersion);
            bytesValue = JsonSerializer.SerializeToUtf8Bytes(versioned, JsonOptions.Indented);
        }
        AtomicWrite(Path.Combine(output, "manifest.json"), bytesValue);
        var manifestHash = Sha256(bytesValue);
        AtomicWrite(Path.Combine(output, "manifest.sha256"), Encoding.ASCII.GetBytes(manifestHash + "  manifest.json\n"));
        return new GenerationRunSummary(configHash, manifestHash, markers.Length, rows, splitCounts, familyCounts, rejections, bytes, complete);
    }

    private static object ContextDocument(GeneratedContext c, CandidateGenerationSettings settings) => new
    {
        schema_version = "1.0.0", context_id = c.ContextId.Value, curve_id = c.CurveId.Value, subgroup_id = c.SubgroupId.Value,
        field_bits = BitLength(c.Curve.Modulus.Value), experimental_regime = "correctness", root_seed = settings.RootSeed.ToString(CultureInfo.InvariantCulture),
        context_seed = c.Seed.ToString(CultureInfo.InvariantCulture), split = Wire(c.Split), model_mode = c.EdwardsConvertible ? "edwards_convertible" : "weierstrass",
        modulus = c.Curve.Modulus.Value.ToString(CultureInfo.InvariantCulture), a = c.Curve.A.Value.ToString(CultureInfo.InvariantCulture),
        b = c.Curve.B.Value.ToString(CultureInfo.InvariantCulture), full_curve_order = c.Curve.FullOrder!.Value.Value.ToString(CultureInfo.InvariantCulture),
        subgroup_order = c.Subgroup.Order.Value.ToString(CultureInfo.InvariantCulture), cofactor = (c.Curve.FullOrder.Value.Value / c.Subgroup.Order.Value).ToString(CultureInfo.InvariantCulture),
        generator = Point(c.Subgroup.Generator), target = Point(c.Target), validation_scalar = c.HiddenScalar.ToString(CultureInfo.InvariantCulture)
    };

    private static object CandidateDocument(GeneratedContext context, GeneratedCandidate candidate) => new
    {
        schema_version = "1.0.0", candidate_id = candidate.Configuration.CandidateId.Value, context_id = context.ContextId.Value,
        curve_id = context.CurveId.Value, subgroup_id = context.SubgroupId.Value, configuration_hash = candidate.Configuration.ConfigurationHash.Value,
        split = Wire(context.Split), family = candidate.Family == CandidateFamily.Random ? "random" : "structured",
        candidate_seed = candidate.Configuration.RootSeed.ToString(CultureInfo.InvariantCulture), r = candidate.Configuration.R,
        steps = candidate.Configuration.Increments.Select(step => new { alpha = S(step.Alpha), beta = S(step.Beta), x = S(step.Point.X.Value), y = S(step.Point.Y.Value) }),
        validation_status = "valid"
    };

    private static object Point(WeierstrassPoint point) => new { x = S(point.X.Value), y = S(point.Y.Value) };
    private static string S(BigInteger value) => value.ToString(CultureInfo.InvariantCulture);
    private static string Wire(DatasetSplit split) => split switch { DatasetSplit.Train => "train", DatasetSplit.Validation => "validation", _ => "test" };
    private static int BitLength(BigInteger value) => (int)Math.Ceiling(BigInteger.Log(value, 2));

    private static void ValidateMarker(string output, string markerPath, string configHash)
    {
        using var document = JsonDocument.Parse(File.ReadAllBytes(markerPath));
        var root = document.RootElement;
        if (root.GetProperty("configuration_hash").GetString() != configHash) throw new InvalidDataException("Resume marker belongs to another configuration.");
        foreach (var prefix in new[] { "context", "candidate" })
        {
            var relative = root.GetProperty(prefix + "_path").GetString()!;
            var path = Path.GetFullPath(Path.Combine(output, relative));
            if (!path.StartsWith(Path.GetFullPath(output) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
                throw new InvalidDataException("Resume shard is missing or outside output root.");
            if (Sha256(File.ReadAllBytes(path)) != root.GetProperty(prefix + "_sha256").GetString()) throw new InvalidDataException("Resume shard hash mismatch.");
        }
    }

    private static void AtomicWrite(string path, byte[] bytes)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp-" + Guid.NewGuid().ToString("N");
        File.WriteAllBytes(temporary, bytes);
        File.Move(temporary, path, true);
    }

    private static string Sha256(byte[] bytes) => "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
}

internal static class JsonOptions
{
    public static readonly JsonSerializerOptions Strict = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    public static readonly JsonSerializerOptions Compact = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    public static readonly JsonSerializerOptions Indented = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower, WriteIndented = true };
}
