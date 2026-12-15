using System.Text.Json;
using System.Text.Json.Serialization;

namespace AdaptiveRho.Parallel;

/// <summary>A frozen, trusted-host bootstrap, not AWS authorization. Live funding,
/// task identity and cancellation remain the host's responsibility.</summary>
public sealed record AdaptiveWorkerAssignment(
    [property: JsonRequired] string SchemaVersion,
    [property: JsonRequired] AdaptiveCampaignSession State,
    [property: JsonRequired] string Token,
    [property: JsonRequired] int Fence,
    [property: JsonRequired] string TaskId,
    [property: JsonRequired] string PlanHash,
    [property: JsonRequired] string ExecutionProfileHash,
    [property: JsonRequired] long DeadlineUnixSeconds,
    [property: JsonRequired] int ProgressIntervalMilliseconds,
    [property: JsonRequired] int MaximumSamples)
{
    private static readonly JsonSerializerOptions Options = new()
        { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, MaxDepth = 32 };
    public CampaignStart Validate(long nowUnixSeconds)
    {
        State.Validate();
        var plan = State.Campaign.Boundary.Plan;
        var ticket = State.Campaign.Starts.SingleOrDefault(x => x.Token == Token);
        if (SchemaVersion != "14B.adaptive-worker-assignment.1" || State.SchemaVersion != "14B.adaptive-session.2" ||
            State.Cancelled || State.Campaign.Boundary.Stopped || State.Campaign.Boundary.Pending is not null ||
            ticket is null || ticket.Fence != Fence || ticket.TaskStopped || ticket.Outcome != PartitionOutcome.Unknown ||
            ticket.PlanHash != PlanHash || plan.PlanHash != PlanHash ||
            plan.Parameters.ExecutionProfileHash != ExecutionProfileHash ||
            !State.Tasks.Any(t => t.Token == Token && t.Fence == Fence && t.TaskId == TaskId) ||
            State.Campaign.Closures.Any(c => c.EpochId == ticket.EpochId) ||
            nowUnixSeconds < State.LastObservedUnixSeconds || nowUnixSeconds >= DeadlineUnixSeconds ||
            DeadlineUnixSeconds > plan.DeadlineUnixSeconds || DeadlineUnixSeconds - nowUnixSeconds > 600 ||
            ProgressIntervalMilliseconds is < 100 or > 60000 || MaximumSamples is < 2 or > 128)
            throw new InvalidDataException("Adaptive worker assignment is not executable.");
        return ticket;
    }

    public static AdaptiveWorkerAssignment Parse(string json, long nowUnixSeconds)
    {
        if (json.Length is < 1 or > 262144) throw new InvalidDataException("Adaptive assignment size rejected.");
        using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 32 });
        CheckDuplicates(doc.RootElement);
        var value = JsonSerializer.Deserialize<AdaptiveWorkerAssignment>(json, Options)
            ?? throw new InvalidDataException("Missing adaptive assignment.");
        value.Validate(nowUnixSeconds);
        return value;
    }

    private static void CheckDuplicates(JsonElement node)
    {
        if (node.ValueKind == JsonValueKind.Object)
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var field in node.EnumerateObject())
            {
                if (!names.Add(field.Name)) throw new InvalidDataException("Duplicate assignment field.");
                CheckDuplicates(field.Value);
            }
        }
        else if (node.ValueKind == JsonValueKind.Array) foreach (var item in node.EnumerateArray()) CheckDuplicates(item);
    }
}
