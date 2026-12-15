using System.Text;
using System.Text.Json;

namespace AdaptiveRho.Experiments;

/// <summary>Versioned output bytes, not a general sorted-key canonical JSON format.</summary>
public static class ExperimentOutputJson
{
    public const string LegacyVersion = "step10.1";
    public const string PortableVersion = "step14a.1";
    public const string PilotVersion = "pilot-unit.1";

    public static byte[] Serialize<T>(T value, string runnerVersion)
    {
        if (runnerVersion is not (LegacyVersion or PortableVersion or PilotVersion))
            throw new NotSupportedException("Unsupported experiment output version.");
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value, JsonOptions.Indented);
        if (runnerVersion == LegacyVersion) return bytes;
        // JSON string contents are escaped by the serializer. Only formatting
        // line endings are normalized, before hashing or writing any file.
        return Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(bytes).Replace("\r\n", "\n", StringComparison.Ordinal));
    }
}
