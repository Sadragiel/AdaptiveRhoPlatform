using System.Text.Json;

namespace AdaptiveRho.Parallel;

public sealed record CampaignStateRevision(long Revision, BoundedCampaignState State);

/// <summary>Trusted local artifact directory only. Not a distributed lock or AWS ledger.</summary>
public sealed class LocalCampaignStateStore
{
    private readonly string _directory;
    private readonly string _campaignId;
    private string DataPath => Path.Combine(_directory, "campaign-state.json");
    private sealed record Stored(long Revision, string StateJson, string Sha256);

    public LocalCampaignStateStore(string directory, string campaignId)
    {
        if (!Path.IsPathFullyQualified(directory) || string.IsNullOrWhiteSpace(campaignId))
            throw new ArgumentException("Dedicated absolute directory and campaign ID required.");
        _directory = Path.GetFullPath(directory); _campaignId = campaignId;
        Directory.CreateDirectory(_directory);
        if ((File.GetAttributes(_directory) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("State directory must not be linked.");
    }

    private FileStream Lock() => new(Path.Combine(_directory, "campaign-state.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    public CampaignStateRevision Create(BoundedCampaignState state)
    {
        Check(state);
        if (state.Starts.Length != 0 || state.Closures.Length != 0 || state.Boundary != new EpochBoundaryState(state.Boundary.Plan))
            throw new InvalidDataException("Creation requires a fresh campaign, not imported partial history.");
        using var guard = Lock();
        if (File.Exists(DataPath)) throw new InvalidOperationException("Campaign already exists; reconcile instead of resetting.");
        var revision = new CampaignStateRevision(0, state); Write(revision, false); return revision;
    }

    public CampaignStateRevision Read() { using var guard = Lock(); return ReadLocked(); }

    private void Check(BoundedCampaignState state)
    {
        state.Validate();
        if (state.Boundary.Plan.CampaignId != _campaignId) throw new InvalidDataException("Campaign mismatch.");
    }

    private CampaignStateRevision ReadLocked()
    {
        var file = new FileInfo(DataPath);
        if (!file.Exists || file.Length > 1024 * 1024 || (file.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("State absent, linked or oversized.");
        var record = JsonSerializer.Deserialize<Stored>(File.ReadAllText(DataPath)) ?? throw new InvalidDataException("Missing state.");
        if (record.Revision < 0 || ControllerIdentity.Hash(record.StateJson) != record.Sha256)
            throw new InvalidDataException("State integrity failure.");
        var state = JsonSerializer.Deserialize<BoundedCampaignState>(record.StateJson) ?? throw new InvalidDataException("Missing campaign.");
        Check(state); return new(record.Revision, state);
    }

    public bool TryApply(long expectedRevision, Func<BoundedCampaignState, BoundedCampaignState> reduce)
    {
        using var guard = Lock();
        var current = ReadLocked();
        if (current.Revision != expectedRevision) return false;
        var next = reduce(current.State); Check(next);
        var old = current.State; var a = old.Boundary.Plan; var b = next.Boundary.Plan;
        if (a.PlanHash != b.PlanHash && (old.Boundary.Pending?.Target.PlanHash != b.PlanHash ||
            next.Boundary.Pending is not null || old.ActiveReservations != 0 ||
            !old.Closures.Any(c => c.EpochId == a.Parameters.EpochId)))
            throw new InvalidDataException("Epoch change requires an already persisted, drained transition.");
        if (a.MaximumTotalStarts != b.MaximumTotalStarts || a.MaximumConcurrentWorkers != b.MaximumConcurrentWorkers ||
            a.LogicalPartitions != b.LogicalPartitions || a.DeadlineUnixSeconds != b.DeadlineUnixSeconds ||
            old.MaximumReservedMicroUsd != next.MaximumReservedMicroUsd || old.PerStartReserveMicroUsd != next.PerStartReserveMicroUsd ||
            next.Starts.Length < old.Starts.Length || next.Closures.Length < old.Closures.Length ||
            !next.Closures.Take(old.Closures.Length).SequenceEqual(old.Closures) ||
            next.Boundary.LastSequence < old.Boundary.LastSequence || (old.Boundary.Stopped && !next.Boundary.Stopped))
            throw new InvalidDataException("Campaign history or hard bounds cannot reset.");
        for (var i = 0; i < old.Starts.Length; i++)
        {
            var prior = old.Starts[i]; var after = next.Starts[i];
            if (prior with { Outcome = after.Outcome, TaskStopped = after.TaskStopped } != after ||
                (prior.TaskStopped && !after.TaskStopped) ||
                (prior.Outcome != PartitionOutcome.Unknown && prior.Outcome != after.Outcome))
                throw new InvalidDataException("Ticket history cannot be replaced or rolled back.");
        }
        if (JsonSerializer.Serialize(next) == JsonSerializer.Serialize(old)) return true;
        Write(new(checked(current.Revision + 1), next), true); return true;
    }

    private void Write(CampaignStateRevision value, bool replace)
    {
        var json = JsonSerializer.Serialize(value.State);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new Stored(value.Revision, json, ControllerIdentity.Hash(json)));
        if (bytes.Length > 1024 * 1024) throw new InvalidDataException("State too large.");
        var temporary = Path.Combine(_directory, "campaign-state-" + Guid.NewGuid().ToString("N") + ".tmp");
        using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        { stream.Write(bytes); stream.Flush(true); }
        File.Move(temporary, DataPath, replace);
    }
}
