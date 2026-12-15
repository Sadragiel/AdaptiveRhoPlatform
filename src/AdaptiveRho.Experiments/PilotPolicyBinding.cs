using System.Text.Json;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Experiments;

/// <summary>The immutable policy hash in unit settings covers the conversion
/// binding as well as the unchanged versioned walk configuration hash.</summary>
public static class PilotPolicyBinding
{
    public static void Validate(JsonElement policy, RAddingWalkKernel kernel)
    {
        if (policy.GetProperty("schema_version").GetString() != "pilot-policy.2" ||
            policy.GetProperty("configuration_hash").GetString() != kernel.Configuration.ConfigurationHash.Value)
            throw new InvalidDataException("Pilot requires an explicitly bound policy version.");
        var expected = policy.GetProperty("conversion_sha256").GetString();
        if (expected != kernel.NativeConversion?.Sha256)
            throw new InvalidDataException("Pilot curve conversion differs from frozen policy.");
        var conversion = policy.GetProperty("conversion");
        if (expected is null ? conversion.ValueKind != JsonValueKind.Null :
            conversion.ValueKind != JsonValueKind.Object || conversion.GetProperty("sha256").GetString() != expected)
            throw new InvalidDataException("Pilot conversion receipt binding mismatch.");
        if (kernel.NativeConversion is { } actual)
        {
            var fields = new Dictionary<string, string> { ["version"] = actual.Version, ["modulus"] = actual.Modulus,
                ["weierstrass_a"] = actual.WeierstrassA, ["weierstrass_b"] = actual.WeierstrassB,
                ["alpha"] = actual.Alpha, ["scale"] = actual.Scale, ["edwards_a"] = actual.EdwardsA,
                ["edwards_d"] = actual.EdwardsD, ["sha256"] = actual.Sha256 };
            if (conversion.EnumerateObject().Count() != fields.Count || fields.Any(pair =>
                !conversion.TryGetProperty(pair.Key, out var value) || value.GetString() != pair.Value))
                throw new InvalidDataException("Pilot conversion parameters differ from executed map.");
        }
    }
}
