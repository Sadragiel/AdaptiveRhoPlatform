using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;

namespace AdaptiveRho.Walks;

public static class WalkConfigurationJson
{
    public static string Serialize(WalkConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true }))
        {
            writer.WriteStartObject();
            writer.WriteString("schema_version", configuration.SchemaVersion);
            writer.WriteString("candidate_id", configuration.CandidateId.Value);
            writer.WriteString("context_id", configuration.ContextId.Value);
            writer.WriteString("curve_id", configuration.CurveId.Value);
            writer.WriteString("subgroup_id", configuration.SubgroupId.Value);
            writer.WriteString("configuration_hash", configuration.ConfigurationHash.Value);
            writer.WriteString("partition", WalkConfiguration.ToWire(configuration.Partition));
            writer.WriteString("arithmetic_mode", WalkConfiguration.ToWire(configuration.ArithmeticMode));
            writer.WriteString("root_seed", configuration.RootSeed.ToString(System.Globalization.CultureInfo.InvariantCulture));
            writer.WriteNumber("r", configuration.R);
            writer.WriteStartArray("tag_mapping"); foreach (var value in configuration.TagMapping) writer.WriteNumberValue(value); writer.WriteEndArray();
            writer.WriteStartObject("feature_flags");
            writer.WriteBoolean("assert_invariant", configuration.Features.AssertInvariant);
            writer.WriteBoolean("negation_canonicalization", configuration.Features.NegationCanonicalization);
            writer.WriteBoolean("non_backtracking", configuration.Features.NonBacktracking);
            writer.WriteBoolean("reject_inverse_pairs", configuration.Features.RejectInversePairs);
            writer.WriteNumber("short_cycle_bound", configuration.Features.ShortCycleBound);
            writer.WriteEndObject();
            writer.WriteStartObject("restart_policy");
            writer.WriteNumber("max_steps_per_restart", configuration.RestartPolicy.MaxStepsPerRestart);
            writer.WriteNumber("max_restarts", configuration.RestartPolicy.MaxRestarts);
            writer.WriteEndObject();
            writer.WriteStartArray("steps");
            foreach (var entry in configuration.Increments)
            {
                writer.WriteStartObject();
                writer.WriteString("alpha", entry.Alpha.ToString(System.Globalization.CultureInfo.InvariantCulture));
                writer.WriteString("beta", entry.Beta.ToString(System.Globalization.CultureInfo.InvariantCulture));
                writer.WriteStartObject("point");
                writer.WriteString("x", entry.Point.X.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                writer.WriteString("y", entry.Point.Y.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                writer.WriteEndObject();
                writer.WriteEndObject();
            }
            writer.WriteEndArray(); writer.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(stream.ToArray());
    }

    public static WalkConfiguration Load(string json, ShortWeierstrassCurve curve)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(json);
        ArgumentNullException.ThrowIfNull(curve);
        using var document = JsonDocument.Parse(json, new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Disallow });
        var root = document.RootElement;
        RequireOnlyProperties(root, "schema_version", "candidate_id", "context_id", "curve_id", "subgroup_id",
            "configuration_hash", "partition", "arithmetic_mode", "root_seed", "r", "tag_mapping",
            "feature_flags", "restart_policy", "steps");
        var schema = root.GetProperty("schema_version").GetString();
        if (schema is not ("1.0.0" or "2.0.0"))
            throw new NotSupportedException("Unsupported walk configuration schema.");
        var steps = root.GetProperty("steps").EnumerateArray().Select(step =>
        {
            RequireOnlyProperties(step, "alpha", "beta", "point");
            var point = step.GetProperty("point");
            RequireOnlyProperties(point, "x", "y");
            var parsed = point.ValueKind == JsonValueKind.Null ? curve.Identity : curve.Point(Parse(point, "x"), Parse(point, "y"));
            return new WalkIncrement(Parse(step, "alpha"), Parse(step, "beta"), parsed);
        }).ToArray();
        if (root.GetProperty("r").GetInt32() != steps.Length) throw new InvalidDataException("Declared r does not match steps length.");
        var flags = root.GetProperty("feature_flags");
        var policy = root.GetProperty("restart_policy");
        RequireOnlyProperties(flags, "assert_invariant", "negation_canonicalization", "non_backtracking", "reject_inverse_pairs", "short_cycle_bound");
        RequireOnlyProperties(policy, "max_steps_per_restart", "max_restarts");
        var partition = root.GetProperty("partition").GetString() switch
        {
            "x_mod_r" => WalkPartition.XModR,
            "tag_mod_r" => WalkPartition.Sha256PointModR,
            _ => throw new InvalidDataException("Unknown partition."),
        };
        var arithmetic = root.GetProperty("arithmetic_mode").GetString() switch
        {
            "affine_weierstrass" => WalkArithmeticMode.AffineWeierstrass,
            "jacobian_weierstrass" => WalkArithmeticMode.JacobianWeierstrass,
            "extended_edwards" => WalkArithmeticMode.ExtendedEdwards,
            "native_jacobian_v2" => WalkArithmeticMode.NativeJacobianV2,
            "native_edwards_v2" => WalkArithmeticMode.NativeEdwardsV2,
            _ => throw new InvalidDataException("Unknown arithmetic mode."),
        };
        if ((schema == "2.0.0") != WalkConfiguration.IsNative(arithmetic))
            throw new InvalidDataException("Walk schema and arithmetic version disagree.");
        return WalkConfiguration.Create(
            new CandidateId(Required(root, "candidate_id")), new ContextId(Required(root, "context_id")),
            new CurveId(Required(root, "curve_id")), new SubgroupId(Required(root, "subgroup_id")),
            partition, arithmetic, ulong.Parse(Required(root, "root_seed"), System.Globalization.CultureInfo.InvariantCulture),
            steps, root.GetProperty("tag_mapping").EnumerateArray().Select(item => item.GetInt32()),
            new WalkFeatureFlags(flags.GetProperty("assert_invariant").GetBoolean(),
                flags.GetProperty("negation_canonicalization").GetBoolean(), flags.GetProperty("non_backtracking").GetBoolean(),
                flags.GetProperty("reject_inverse_pairs").GetBoolean(), flags.GetProperty("short_cycle_bound").GetInt32()),
            new WalkRestartPolicy(policy.GetProperty("max_steps_per_restart").GetInt32(), policy.GetProperty("max_restarts").GetInt32()),
            new ConfigurationHash(Required(root, "configuration_hash")));
    }

    private static string Required(JsonElement element, string name) =>
        element.GetProperty(name).GetString() ?? throw new InvalidDataException($"{name} must be a string.");
    private static BigInteger Parse(JsonElement element, string name) =>
        BigInteger.Parse(Required(element, name), System.Globalization.CultureInfo.InvariantCulture);

    private static void RequireOnlyProperties(JsonElement element, params string[] allowed)
    {
        var names = new HashSet<string>(allowed, StringComparer.Ordinal);
        foreach (var property in element.EnumerateObject())
            if (!names.Contains(property.Name)) throw new InvalidDataException($"Unknown property '{property.Name}'.");
    }
}
