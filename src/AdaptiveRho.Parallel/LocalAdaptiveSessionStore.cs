using System.Text.Json;

namespace AdaptiveRho.Parallel;

/// <summary>
/// Local CAS persistence for the SAME command reducer used by the portable host.
/// Atomic file replacement is not a distributed lock, funding grant or AWS evidence.
/// A lost response is reconciled by the exact command ID/hash, not a new command.
/// </summary>
public sealed class LocalAdaptiveSessionStore
{
    private readonly string _directory;
    private readonly string _campaignId;
    private string DataPath => Path.Combine(_directory, "adaptive-session.json");
    private sealed record Stored(string StateJson, string Sha256);

    public LocalAdaptiveSessionStore(string directory, string campaignId)
    {
        if (!Path.IsPathFullyQualified(directory)) throw new ArgumentException("Absolute dedicated artifact directory required.");
        _directory = Path.GetFullPath(directory); _campaignId = campaignId;
        Directory.CreateDirectory(_directory);
        if ((File.GetAttributes(_directory) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("Session directory must not be linked.");
    }

    private FileStream Lock() => new(Path.Combine(_directory, "adaptive-session.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    public void Create(AdaptiveCampaignSession state)
    {
        Check(state);
        if (state.Revision != 0 || state.Campaign.Starts.Length != 0 || state.Campaign.Closures.Length != 0 ||
            state.Cancelled || state.LastMetricSequence != -1 || state.LastObservedUnixSeconds != 0 ||
            state.Campaign.Boundary != new EpochBoundaryState(state.Campaign.Boundary.Plan))
            throw new InvalidDataException("Only a fresh session can be created.");
        using var guard = Lock();
        if (File.Exists(DataPath)) throw new InvalidOperationException("Session exists; cannot reset it.");
        Write(state, false);
    }

    public AdaptiveCampaignSession Read() { using var guard = Lock(); return ReadLocked(); }

    /// <summary>Local-only post-drain critical section. A callback cannot race
    /// admission/activation through this store while consuming the frozen epoch.</summary>
    public T WithClosedEpoch<T>(string expectedStateHash, Func<AdaptiveCampaignSession, T> operation)
    {
        using var guard = Lock();
        var state = ReadLocked();
        if (ControllerIdentity.Hash(JsonSerializer.Serialize(state)) != expectedStateHash ||
            state.Cancelled || state.Campaign.ActiveReservations != 0 || state.Campaign.Boundary.Pending is not null ||
            !state.Campaign.Closures.Any(c => c.EpochId == state.Campaign.Boundary.Plan.Parameters.EpochId) ||
            state.Campaign.Starts.Any(s => !s.TaskStopped || s.Outcome == PartitionOutcome.Unknown))
            throw new InvalidOperationException("A matching closed, drained, non-cancelled epoch is required.");
        return operation(state);
    }

    public AdaptiveSessionTransition Apply(AdaptiveSessionCommand command)
    {
        using var guard = Lock();
        var current = ReadLocked();
        var transition = current.Apply(command);
        Check(transition.State);
        if (!transition.Replayed) Write(transition.State, true);
        return transition;
    }

    private void Check(AdaptiveCampaignSession state)
    {
        state.Validate();
        if (state.Campaign.Boundary.Plan.CampaignId != _campaignId) throw new InvalidDataException("Campaign mismatch.");
    }

    private AdaptiveCampaignSession ReadLocked()
    {
        var file = new FileInfo(DataPath);
        if (!file.Exists || file.Length > 2 * AdaptiveSessionProtocol.MaximumJsonCharacters ||
            (file.Attributes & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException("Session absent, linked or oversized.");
        var stored = JsonSerializer.Deserialize<Stored>(File.ReadAllText(DataPath)) ?? throw new InvalidDataException("Missing session.");
        if (ControllerIdentity.Hash(stored.StateJson) != stored.Sha256) throw new InvalidDataException("Session checksum failed.");
        // Same strict reader as the cross-process host, including duplicate/extra-key rejection.
        var response = AdaptiveSessionProtocol.Process("{\"SchemaVersion\":\"14B.adaptive-request.1\",\"Action\":\"inspect\",\"State\":" + stored.StateJson + "}");
        var state = JsonSerializer.Deserialize<AdaptiveSessionTransition>(response)!.State;
        Check(state); return state;
    }

    private void Write(AdaptiveCampaignSession state, bool replace)
    {
        var json = JsonSerializer.Serialize(state);
        if (json.Length > AdaptiveSessionProtocol.MaximumJsonCharacters) throw new InvalidDataException("Session too large.");
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new Stored(json, ControllerIdentity.Hash(json)));
        var temporary = Path.Combine(_directory, "adaptive-session-" + Guid.NewGuid().ToString("N") + ".tmp");
        using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        { file.Write(bytes); file.Flush(true); }
        // On failure leave the temporary file as evidence; do not assume rollback/retry.
        File.Move(temporary, DataPath, replace);
    }
}
