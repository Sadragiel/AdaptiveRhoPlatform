using System.Text.Json;
using System.Text.Json.Serialization;

namespace AdaptiveRho.Parallel;

/// <summary>Portable stateless controller process. Never reads credentials or dispatches work.</summary>
public static class AdaptiveSessionProtocol
{
    public const int MaximumJsonCharacters = 1_048_576;
    private static readonly JsonSerializerOptions Options = new()
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        MaxDepth = 32
    };

    public static string Process(string input)
    {
        if (input.Length is < 1 or > MaximumJsonCharacters) throw new InvalidDataException("Controller input size rejected.");
        using var document = JsonDocument.Parse(input, new JsonDocumentOptions { MaxDepth = 32 });
        RejectDuplicates(document.RootElement);
        var root = document.RootElement;
        if (root.GetProperty("SchemaVersion").GetString() != "14B.adaptive-request.1")
            throw new InvalidDataException("Unsupported adaptive request.");
        var action = root.GetProperty("Action").GetString();
        string[] keys = action switch
        {
            "create" => ["SchemaVersion", "Action", "Plan", "Bounds", "MaximumReservedMicroUsd", "PerStartReserveMicroUsd"],
            "apply" => ["SchemaVersion", "Action", "State", "Command"],
            "inspect" => ["SchemaVersion", "Action", "State"],
            _ => throw new InvalidDataException("Unknown adaptive request action.")
        };
        if (action == "create" && root.TryGetProperty("ValidatedConfigurationHashes", out _))
            keys = [.. keys, "ValidatedConfigurationHashes"];
        if (action == "create" && root.TryGetProperty("TelemetryPolicy", out _))
            keys = [.. keys, "TelemetryPolicy"];
        if (!root.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(keys.Order()))
            throw new InvalidDataException("Unexpected adaptive request fields.");
        T Read<T>(string key) => root.GetProperty(key).Deserialize<T>(Options) ?? throw new InvalidDataException("Missing request data.");
        AdaptiveSessionTransition transition;
        if (action == "create")
            transition = new(AdaptiveCampaignSession.Create(Read<BoundedEpochPlan>("Plan"), Read<ControllerBounds>("Bounds"),
                root.GetProperty("MaximumReservedMicroUsd").GetInt64(), root.GetProperty("PerStartReserveMicroUsd").GetInt64(),
                root.TryGetProperty("ValidatedConfigurationHashes", out _) ? Read<string[]>("ValidatedConfigurationHashes") : null,
                root.TryGetProperty("TelemetryPolicy", out _) ? Read<AdaptiveTelemetryPolicy>("TelemetryPolicy") : null), false);
        else
        {
            var state = Read<AdaptiveCampaignSession>("State").Validate();
            transition = action == "apply" ? state.Apply(Read<AdaptiveSessionCommand>("Command")) : new(state, true);
        }
        var json = JsonSerializer.Serialize(transition, Options);
        if (json.Length > MaximumJsonCharacters) throw new InvalidDataException("Controller output size rejected.");
        return json;
    }

    private static void RejectDuplicates(JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.Object)
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var property in value.EnumerateObject())
            {
                if (!names.Add(property.Name)) throw new InvalidDataException("Duplicate JSON property.");
                RejectDuplicates(property.Value);
            }
        }
        else if (value.ValueKind == JsonValueKind.Array)
            foreach (var item in value.EnumerateArray()) RejectDuplicates(item);
    }
}
