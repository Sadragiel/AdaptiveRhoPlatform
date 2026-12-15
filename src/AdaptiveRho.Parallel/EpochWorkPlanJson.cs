using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AdaptiveRho.Parallel;

/// <summary>Canonical, ASCII-only cross-language plan bytes. Not a launch authorization.</summary>
public static class EpochWorkPlanJson
{
    public const string SchemaVersion = "14B.work-plan.1";
    public const string AdaptiveSchemaVersion = "14B.work-plan.2";
    public const long MaximumSafeInteger = 9007199254740991;

    public static string Serialize(BoundedEpochPlan plan)
    {
        plan.Validate();
        foreach (var id in new[] { plan.CampaignId, plan.Parameters.EpochId, plan.Parameters.ExperimentId })
            if (!Regex.IsMatch(id, "\\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\z")) throw new InvalidDataException("Non-ASCII plan identity.");
        if (!Regex.IsMatch(plan.Parameters.ConfigurationHash, "\\Asha256:[a-f0-9]{64}\\z"))
            throw new InvalidDataException("Invalid configuration digest.");
        if (plan.DeadlineUnixSeconds > MaximumSafeInteger) throw new InvalidDataException("Deadline exceeds interoperable integer range.");
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            var p = plan.Parameters;
            writer.WriteStartObject();
            writer.WriteString("schema_version", plan.SchemaVersion == "14B.epoch-plan.1" ? SchemaVersion : AdaptiveSchemaVersion);
            writer.WriteString("campaign_id", plan.CampaignId);
            writer.WriteString("epoch_id", p.EpochId);
            writer.WriteString("experiment_id", p.ExperimentId);
            writer.WriteString("configuration_hash", p.ConfigurationHash);
            writer.WriteString("execution_profile_hash", p.ExecutionProfileHash);
            writer.WriteNumber("distinguished_bits", p.DistinguishedBits);
            writer.WriteNumber("batch_size", p.BatchSize);
            writer.WriteNumber("desired_workers", p.WorkerCount);
            writer.WriteNumber("task_allocation", p.TaskAllocation);
            writer.WriteNumber("restart_limit", p.RestartLimit);
            writer.WriteNumber("logical_partitions", plan.LogicalPartitions);
            writer.WriteNumber("maximum_concurrent_workers", plan.MaximumConcurrentWorkers);
            writer.WriteNumber("maximum_total_starts", plan.MaximumTotalStarts);
            writer.WriteNumber("deadline_unix_seconds", plan.DeadlineUnixSeconds);
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(buffer.ToArray());
    }

    public static string WireHash(BoundedEpochPlan plan) => ControllerIdentity.Hash(Serialize(plan));

    public static BoundedEpochPlan Parse(string canonicalJson, string expectedWireHash)
    {
        if (canonicalJson is null || canonicalJson.Length > 4096 ||
            ControllerIdentity.Hash(canonicalJson) != expectedWireHash)
            throw new InvalidDataException("Plan bytes or expected wire hash invalid.");
        try
        {
            using var document = JsonDocument.Parse(canonicalJson, new JsonDocumentOptions { MaxDepth = 4 });
            var root = document.RootElement;
            string Text(string key) => root.GetProperty(key).GetString() ?? throw new InvalidDataException("Missing string.");
            int Number(string key) => root.GetProperty(key).GetInt32();
            var schema = Text("schema_version");
            if (schema is not (SchemaVersion or AdaptiveSchemaVersion)) throw new InvalidDataException("Unsupported work plan version.");
            var parameters = new ControllerParameters(Number("distinguished_bits"), Number("batch_size"),
                Number("desired_workers"), Number("task_allocation"), Number("restart_limit"),
                Text("configuration_hash"), Text("epoch_id"), Text("experiment_id"));
            var plan = new BoundedEpochPlan(schema == SchemaVersion ? "14B.epoch-plan.1" : "14B.epoch-plan.2", Text("campaign_id"), parameters,
                Number("logical_partitions"), Number("maximum_concurrent_workers"), Number("maximum_total_starts"),
                root.GetProperty("deadline_unix_seconds").GetInt64()).Validate();
            // Exact canonical bytes reject extra/duplicate keys, alternate order, whitespace,
            // escaped IDs and alternate number encodings identically in C# and TypeScript.
            if (Serialize(plan) != canonicalJson) throw new InvalidDataException("Noncanonical or inconsistent work plan.");
            return plan;
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException or OverflowException)
        { throw new InvalidDataException("Malformed work plan.", error); }
    }
}
