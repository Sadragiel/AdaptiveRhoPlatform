using System.Text.Json;

namespace AdaptiveRho.Parallel;

public sealed record EpochStateRevision(long Revision, EpochBoundaryState State);

/// <summary>Local artifact-backed CAS adapter. Never an AWS admission or budget ledger.</summary>
public sealed class LocalEpochStateStore
{
    private readonly string _directory;
    private readonly string _campaign;
    private string DataPath => Path.Combine(_directory, "epoch-state.json");
    private sealed record Stored(long Revision, string StateJson, string Sha256);

    public LocalEpochStateStore(string directory, string campaignId)
    {
        if (!Path.IsPathFullyQualified(directory) || string.IsNullOrWhiteSpace(campaignId))
            throw new ArgumentException("Dedicated absolute artifact directory and campaign required.");
        _directory = Path.GetFullPath(directory); _campaign = campaignId;
        Directory.CreateDirectory(_directory);
        if ((File.GetAttributes(_directory) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("State directory must not be a link.");
    }

    private FileStream Lock() => new(Path.Combine(_directory, "epoch-state.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    public EpochStateRevision Create(BoundedEpochPlan plan)
    {
        plan.Validate();
        if (plan.CampaignId != _campaign) throw new InvalidDataException("Campaign mismatch.");
        using var guard = Lock();
        if (File.Exists(DataPath)) throw new InvalidOperationException("State already exists; read instead of resetting.");
        var value = new EpochStateRevision(0, new(plan)); Write(value, false); return value;
    }

    public EpochStateRevision Read()
    {
        using var guard = Lock(); return ReadLocked();
    }

    private EpochStateRevision ReadLocked()
    {
        var info = new FileInfo(DataPath);
        if (!info.Exists || info.Length > 1024 * 1024 || (info.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("State absent, linked or oversized.");
        var record = JsonSerializer.Deserialize<Stored>(File.ReadAllText(DataPath)) ?? throw new InvalidDataException("Missing state.");
        if (record.Revision < 0 || ControllerIdentity.Hash(record.StateJson) != record.Sha256)
            throw new InvalidDataException("State integrity failure.");
        var state = JsonSerializer.Deserialize<EpochBoundaryState>(record.StateJson) ?? throw new InvalidDataException("Missing boundary.");
        state.Plan.Validate();
        if (state.Plan.CampaignId != _campaign) throw new InvalidDataException("Campaign mismatch.");
        return new(record.Revision, state);
    }

    /// <summary>Read and reduce inside the lock; stale revisions never apply decisions.</summary>
    public bool TryApply(long expectedRevision, Func<EpochBoundaryState, EpochBoundaryState> reduce)
    {
        using var guard = Lock();
        var current = ReadLocked();
        if (current.Revision != expectedRevision) return false;
        var next = reduce(current.State); next.Plan.Validate();
        if (next.Plan.CampaignId != _campaign || next.Plan.MaximumTotalStarts != current.State.Plan.MaximumTotalStarts ||
            next.Plan.MaximumConcurrentWorkers != current.State.Plan.MaximumConcurrentWorkers ||
            next.Plan.LogicalPartitions != current.State.Plan.LogicalPartitions ||
            next.Plan.DeadlineUnixSeconds != current.State.Plan.DeadlineUnixSeconds)
            throw new InvalidDataException("Reducer changed the immutable campaign bounds.");
        if (JsonSerializer.Serialize(next) == JsonSerializer.Serialize(current.State)) return true;
        Write(new(checked(current.Revision + 1), next), true); return true;
    }

    private void Write(EpochStateRevision value, bool replace)
    {
        var json = JsonSerializer.Serialize(value.State);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new Stored(value.Revision, json, ControllerIdentity.Hash(json)));
        if (bytes.Length > 1024 * 1024) throw new InvalidDataException("State too large.");
        var temp = Path.Combine(_directory, "epoch-state-" + Guid.NewGuid().ToString("N") + ".tmp");
        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        { stream.Write(bytes); stream.Flush(true); }
        // Same-directory rename. Leave temp evidence on uncertain failure; never retry a write blindly.
        File.Move(temp, DataPath, replace);
    }
}
