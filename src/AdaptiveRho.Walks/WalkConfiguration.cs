using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;

namespace AdaptiveRho.Walks;

public enum WalkPartition { XModR, Sha256PointModR }
public enum WalkArithmeticMode { AffineWeierstrass, JacobianWeierstrass, ExtendedEdwards, NativeJacobianV2, NativeEdwardsV2 }

public sealed record WalkFeatureFlags(
    bool AssertInvariant = false,
    bool NegationCanonicalization = false,
    bool NonBacktracking = false,
    bool RejectInversePairs = false,
    int ShortCycleBound = 0);

public sealed record WalkRestartPolicy(int MaxStepsPerRestart, int MaxRestarts)
{
    public WalkRestartPolicy Validate()
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(MaxStepsPerRestart);
        ArgumentOutOfRangeException.ThrowIfNegative(MaxRestarts);
        return this;
    }
}

public sealed record WalkIncrement(BigInteger Alpha, BigInteger Beta, WeierstrassPoint Point);

public sealed class WalkConfiguration
{
    public const string CurrentSchemaVersion = "1.0.0";
    private static readonly HashSet<int> SupportedR = [8, 16, 32, 64];

    private WalkConfiguration(
        CandidateId candidateId, ContextId contextId, CurveId curveId, SubgroupId subgroupId,
        ConfigurationHash configurationHash, WalkPartition partition, WalkArithmeticMode arithmeticMode,
        ulong rootSeed, IReadOnlyList<WalkIncrement> increments, IReadOnlyList<int> tagMapping,
        WalkFeatureFlags features, WalkRestartPolicy restartPolicy)
    {
        CandidateId = candidateId;
        ContextId = contextId;
        CurveId = curveId;
        SubgroupId = subgroupId;
        ConfigurationHash = configurationHash;
        Partition = partition;
        ArithmeticMode = arithmeticMode;
        RootSeed = rootSeed;
        Increments = increments;
        TagMapping = tagMapping;
        Features = features;
        RestartPolicy = restartPolicy;
    }

    public string SchemaVersion => IsNative(ArithmeticMode) ? "2.0.0" : CurrentSchemaVersion;
    public static bool IsNative(WalkArithmeticMode mode) => mode is WalkArithmeticMode.NativeJacobianV2 or WalkArithmeticMode.NativeEdwardsV2;
    public CandidateId CandidateId { get; }
    public ContextId ContextId { get; }
    public CurveId CurveId { get; }
    public SubgroupId SubgroupId { get; }
    public ConfigurationHash ConfigurationHash { get; }
    public WalkPartition Partition { get; }
    public WalkArithmeticMode ArithmeticMode { get; }
    public ulong RootSeed { get; }
    public int R => Increments.Count;
    public IReadOnlyList<WalkIncrement> Increments { get; }
    public IReadOnlyList<int> TagMapping { get; }
    public WalkFeatureFlags Features { get; }
    public WalkRestartPolicy RestartPolicy { get; }

    public static WalkConfiguration Create(
        CandidateId candidateId, ContextId contextId, CurveId curveId, SubgroupId subgroupId,
        WalkPartition partition, WalkArithmeticMode arithmeticMode, ulong rootSeed,
        IEnumerable<WalkIncrement> increments, IEnumerable<int>? tagMapping,
        WalkFeatureFlags? features, WalkRestartPolicy restartPolicy,
        ConfigurationHash? declaredHash = null)
    {
        var entries = increments?.ToArray() ?? throw new ArgumentNullException(nameof(increments));
        if (!SupportedR.Contains(entries.Length))
            throw new ArgumentOutOfRangeException(nameof(increments), "r must be exactly 8, 16, 32, or 64.");
        if (entries.Any(entry => entry.Point is null || entry.Point.IsIdentity))
            throw new ArgumentException("Increment points must be finite and non-identity.", nameof(increments));
        var curve = entries[0].Point.Curve;
        if (entries.Any(entry => !curve.Contains(entry.Point)))
            throw new ArgumentException("Every increment must belong to one curve.", nameof(increments));

        var mapping = tagMapping?.ToArray() ?? Enumerable.Range(0, entries.Length).ToArray();
        if (mapping.Length != entries.Length || mapping.Any(index => index < 0 || index >= entries.Length))
            throw new ArgumentException("Tag mapping must contain r indices in [0,r).", nameof(tagMapping));
        features ??= new WalkFeatureFlags();
        if (features.ShortCycleBound is < 0 or > 4)
            throw new ArgumentOutOfRangeException(nameof(features), "Short-cycle bound must be in [0,4].");
        restartPolicy.Validate();

        var hash = ComputeHash(contextId, curveId, subgroupId, partition, arithmeticMode,
            rootSeed, entries, mapping, features, restartPolicy);
        if (declaredHash is { } expected && expected != hash)
            throw new InvalidDataException($"Configuration hash mismatch. Declared={expected} Computed={hash}.");
        return new(candidateId, contextId, curveId, subgroupId, hash, partition, arithmeticMode,
            rootSeed, entries, mapping, features, restartPolicy);
    }

    private static ConfigurationHash ComputeHash(
        ContextId contextId, CurveId curveId, SubgroupId subgroupId,
        WalkPartition partition, WalkArithmeticMode arithmeticMode, ulong rootSeed,
        IReadOnlyList<WalkIncrement> increments, IReadOnlyList<int> mapping,
        WalkFeatureFlags features, WalkRestartPolicy restartPolicy)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteString("schema_version", IsNative(arithmeticMode) ? "2.0.0" : CurrentSchemaVersion);
            writer.WriteString("context_id", contextId.Value);
            writer.WriteString("curve_id", curveId.Value);
            writer.WriteString("subgroup_id", subgroupId.Value);
            writer.WriteString("partition", ToWire(partition));
            writer.WriteString("arithmetic_mode", ToWire(arithmeticMode));
            writer.WriteString("root_seed", rootSeed.ToString(System.Globalization.CultureInfo.InvariantCulture));
            writer.WriteStartArray("tag_mapping"); foreach (var value in mapping) writer.WriteNumberValue(value); writer.WriteEndArray();
            writer.WriteStartObject("feature_flags");
            writer.WriteBoolean("assert_invariant", features.AssertInvariant);
            writer.WriteBoolean("negation_canonicalization", features.NegationCanonicalization);
            writer.WriteBoolean("non_backtracking", features.NonBacktracking);
            writer.WriteBoolean("reject_inverse_pairs", features.RejectInversePairs);
            writer.WriteNumber("short_cycle_bound", features.ShortCycleBound);
            writer.WriteEndObject();
            writer.WriteStartObject("restart_policy");
            writer.WriteNumber("max_steps_per_restart", restartPolicy.MaxStepsPerRestart);
            writer.WriteNumber("max_restarts", restartPolicy.MaxRestarts);
            writer.WriteEndObject();
            writer.WriteStartArray("steps");
            foreach (var entry in increments)
            {
                writer.WriteStartObject();
                writer.WriteString("alpha", entry.Alpha.ToString(System.Globalization.CultureInfo.InvariantCulture));
                writer.WriteString("beta", entry.Beta.ToString(System.Globalization.CultureInfo.InvariantCulture));
                if (entry.Point.IsIdentity) writer.WriteNull("point");
                else
                {
                    writer.WriteStartObject("point");
                    writer.WriteString("x", entry.Point.X.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    writer.WriteString("y", entry.Point.Y.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    writer.WriteEndObject();
                }
                writer.WriteEndObject();
            }
            writer.WriteEndArray(); writer.WriteEndObject();
        }
        return new ConfigurationHash("sha256:" + Convert.ToHexString(SHA256.HashData(stream.ToArray())).ToLowerInvariant());
    }

    public static string ToWire(WalkPartition value) => value switch
    {
        WalkPartition.XModR => "x_mod_r",
        WalkPartition.Sha256PointModR => "tag_mod_r",
        _ => throw new ArgumentOutOfRangeException(nameof(value)),
    };

    public static string ToWire(WalkArithmeticMode value) => value switch
    {
        WalkArithmeticMode.AffineWeierstrass => "affine_weierstrass",
        WalkArithmeticMode.JacobianWeierstrass => "jacobian_weierstrass",
        WalkArithmeticMode.ExtendedEdwards => "extended_edwards",
        WalkArithmeticMode.NativeJacobianV2 => "native_jacobian_v2",
        WalkArithmeticMode.NativeEdwardsV2 => "native_edwards_v2",
        _ => throw new ArgumentOutOfRangeException(nameof(value)),
    };
}
