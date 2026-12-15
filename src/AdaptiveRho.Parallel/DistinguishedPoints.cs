using System.Globalization;
using System.IO.Compression;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.Solvers;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Parallel;

public sealed record DistinguishedPointScope(
    ExperimentId ExperimentId, ContextId ContextId, CurveId CurveId,
    SubgroupId SubgroupId, ConfigurationHash ConfigurationHash)
{
    public string Key => string.Join('|', ExperimentId.Value, ContextId.Value, CurveId.Value,
        SubgroupId.Value, ConfigurationHash.Value);
}

public sealed record DistinguishedPointRecord
{
    public const string CurrentSchemaVersion = "1.1.0";
    [JsonPropertyName("schema_version")] public string SchemaVersion { get; init; } = CurrentSchemaVersion;
    [JsonPropertyName("experiment_id")] public required string ExperimentId { get; init; }
    [JsonPropertyName("context_id")] public required string ContextId { get; init; }
    [JsonPropertyName("curve_id")] public required string CurveId { get; init; }
    [JsonPropertyName("subgroup_id")] public required string SubgroupId { get; init; }
    [JsonPropertyName("configuration_hash")] public required string ConfigurationHash { get; init; }
    [JsonPropertyName("walk_id")] public required string WalkId { get; init; }
    [JsonPropertyName("worker_id")] public required string WorkerId { get; init; }
    [JsonPropertyName("segment_id")] public required string SegmentId { get; init; }
    [JsonPropertyName("lease_attempt")] public required int LeaseAttempt { get; init; }
    [JsonPropertyName("x")] public required string X { get; init; }
    [JsonPropertyName("y")] public required string Y { get; init; }
    [JsonPropertyName("alpha")] public required string Alpha { get; init; }
    [JsonPropertyName("beta")] public required string Beta { get; init; }
    [JsonPropertyName("segment_start_alpha")] public required string SegmentStartAlpha { get; init; }
    [JsonPropertyName("segment_start_beta")] public required string SegmentStartBeta { get; init; }
    [JsonPropertyName("segment_steps")] public required int SegmentSteps { get; init; }
    [JsonPropertyName("step_count")] public required long StepCount { get; init; }
    [JsonPropertyName("distinguished_bits")] public required int DistinguishedBits { get; init; }
    [JsonPropertyName("record_id")] public required string RecordId { get; init; }

    [JsonIgnore] public DistinguishedPointScope Scope => new(new(ExperimentId), new(ContextId), new(CurveId),
        new(SubgroupId), new(ConfigurationHash));
    [JsonIgnore] public BigInteger AlphaValue => BigInteger.Parse(Alpha, CultureInfo.InvariantCulture);
    [JsonIgnore] public BigInteger BetaValue => BigInteger.Parse(Beta, CultureInfo.InvariantCulture);
    [JsonIgnore] public string PointKey => X + ":" + Y;

    public WalkState ToState(ShortWeierstrassCurve curve) =>
        new(curve.Point(BigInteger.Parse(X, CultureInfo.InvariantCulture), BigInteger.Parse(Y, CultureInfo.InvariantCulture)),
            AlphaValue, BetaValue, null);

    public void Validate()
    {
        if (SchemaVersion != CurrentSchemaVersion) throw new NotSupportedException("Unsupported distinguished-point schema.");
        _ = Scope;
        _ = new WalkId(WalkId);
        if (string.IsNullOrWhiteSpace(WorkerId) || string.IsNullOrWhiteSpace(SegmentId))
            throw new InvalidDataException("Worker and segment identities are required.");
        if (LeaseAttempt < 1 || SegmentSteps < 1 || StepCount < SegmentSteps || DistinguishedBits is < 1 or > 63)
            throw new InvalidDataException("Invalid lease, step, or distinguished-point metadata.");
        _ = BigInteger.Parse(X, CultureInfo.InvariantCulture);
        _ = BigInteger.Parse(Y, CultureInfo.InvariantCulture);
        _ = AlphaValue; _ = BetaValue;
        _ = BigInteger.Parse(SegmentStartAlpha, CultureInfo.InvariantCulture);
        _ = BigInteger.Parse(SegmentStartBeta, CultureInfo.InvariantCulture);
        if (!RecordId.StartsWith("sha256:", StringComparison.Ordinal) || RecordId.Length != 71)
            throw new InvalidDataException("record_id must be a SHA-256 identity.");
        if (ComputeRecordId(this with { RecordId = string.Empty }) != RecordId)
            throw new InvalidDataException("record_id does not match the logical payload.");
    }

    public static string ComputeRecordId(DistinguishedPointRecord value)
    {
        var logical = string.Join('|', value.SchemaVersion, value.ExperimentId, value.ContextId, value.CurveId,
            value.SubgroupId, value.ConfigurationHash, value.WalkId, value.SegmentId, value.X, value.Y,
            value.Alpha, value.Beta, value.SegmentStartAlpha, value.SegmentStartBeta,
            value.SegmentSteps.ToString(CultureInfo.InvariantCulture), value.StepCount.ToString(CultureInfo.InvariantCulture),
            value.DistinguishedBits.ToString(CultureInfo.InvariantCulture));
        return "sha256:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(logical))).ToLowerInvariant();
    }
}

public static class DistinguishedPredicate
{
    public static bool IsDistinguished(WeierstrassPoint point, int bits)
    {
        if (bits is < 1 or > 63) throw new ArgumentOutOfRangeException(nameof(bits));
        if (point.IsIdentity) return false;
        // X is unchanged by negation canonicalization, so the predicate cannot
        // change when the active walk maps P to -P.
        var bytes = point.X.Value.ToByteArray(isUnsigned: true, isBigEndian: true);
        var digest = SHA256.HashData(bytes);
        var remaining = bits;
        foreach (var value in digest)
        {
            var take = Math.Min(remaining, 8);
            if ((value >> (8 - take)) != 0) return false;
            remaining -= take;
            if (remaining == 0) return true;
        }
        return true;
    }
}

public sealed record CompressedDistinguishedPointBatch(
    string SchemaVersion, string Compression, int RecordCount, string PayloadSha256, byte[] Payload);

public static class DistinguishedPointBatchCodec
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = null,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };

    public static CompressedDistinguishedPointBatch Encode(IReadOnlyList<DistinguishedPointRecord> records)
    {
        if (records.Count == 0) throw new ArgumentException("A DP batch cannot be empty.", nameof(records));
        foreach (var record in records) record.Validate();
        var raw = JsonSerializer.SerializeToUtf8Bytes(records, Options);
        using var output = new MemoryStream();
        using (var compressor = new BrotliStream(output, CompressionLevel.Fastest, leaveOpen: true)) compressor.Write(raw);
        var payload = output.ToArray();
        return new("1.0.0", "br", records.Count, Hash(payload), payload);
    }

    public static IReadOnlyList<DistinguishedPointRecord> Decode(CompressedDistinguishedPointBatch batch)
    {
        if (batch.SchemaVersion != "1.0.0" || batch.Compression != "br" || batch.RecordCount is < 1 or > 4096
            || batch.Payload.Length > 4 * 1024 * 1024 || Hash(batch.Payload) != batch.PayloadSha256)
            throw new InvalidDataException("Compressed DP batch envelope is invalid.");
        using var input = new MemoryStream(batch.Payload);
        using var decompressor = new BrotliStream(input, CompressionMode.Decompress);
        using var raw = new MemoryStream();
        var buffer = new byte[8192];
        int read;
        while ((read = decompressor.Read(buffer, 0, buffer.Length)) > 0)
        {
            if (raw.Length + read > 16 * 1024 * 1024) throw new InvalidDataException("DP batch expands beyond limit.");
            raw.Write(buffer, 0, read);
        }
        var records = JsonSerializer.Deserialize<DistinguishedPointRecord[]>(raw.ToArray(), Options)
            ?? throw new InvalidDataException("Compressed DP batch is empty.");
        if (records.Length != batch.RecordCount) throw new InvalidDataException("Compressed DP batch count mismatch.");
        foreach (var record in records) record.Validate();
        return records;
    }

    private static string Hash(byte[] bytes) =>
        "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
}

public enum DistinguishedInsertKind
{
    Accepted,
    RetryDuplicateDelivery,
    DuplicateState,
    UninformativeCollision,
    InformativeCollision,
}

public sealed record DistinguishedInsertResult(
    string RecordId, DistinguishedInsertKind Kind, BigInteger? DiscreteLog = null, string? CollidingRecordId = null);

public sealed record DistinguishedBatchResult(IReadOnlyList<DistinguishedInsertResult> Results)
{
    public BigInteger? DiscreteLog => Results.FirstOrDefault(item => item.DiscreteLog is not null)?.DiscreteLog;
}

public interface IDistinguishedPointStore
{
    ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken cancellationToken);
    int StoredPointCount { get; }
    BigInteger? AcceptedDiscreteLog { get; }
}

public sealed class InMemoryDistinguishedPointStore : IDistinguishedPointStore
{
    private readonly PrimeSubgroup _subgroup;
    private readonly WeierstrassPoint _target;
    private readonly object _gate = new();
    private readonly Dictionary<string, DistinguishedPointRecord> _points = new(StringComparer.Ordinal);
    private readonly HashSet<string> _deliveries = new(StringComparer.Ordinal);
    private BigInteger? _accepted;

    public InMemoryDistinguishedPointStore(PrimeSubgroup subgroup, WeierstrassPoint target)
    {
        _subgroup = subgroup ?? throw new ArgumentNullException(nameof(subgroup));
        _target = target ?? throw new ArgumentNullException(nameof(target));
        if (!subgroup.Contains(target)) throw new ArgumentException("Target is outside the subgroup.", nameof(target));
    }

    public int StoredPointCount { get { lock (_gate) return _points.Count; } }
    public BigInteger? AcceptedDiscreteLog { get { lock (_gate) return _accepted; } }

    public ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var records = DistinguishedPointBatchCodec.Decode(batch);
        var results = new List<DistinguishedInsertResult>(records.Count);
        lock (_gate)
        {
            foreach (var record in records)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!_deliveries.Add(record.RecordId))
                {
                    results.Add(new(record.RecordId, DistinguishedInsertKind.RetryDuplicateDelivery));
                    continue;
                }
                var state = record.ToState(_subgroup.Curve);
                if (!_subgroup.Contains(state.Point)) throw new InvalidDataException("Submitted distinguished point is outside the subgroup.");
                var key = record.Scope.Key + "|" + record.PointKey;
                if (!_points.TryGetValue(key, out var previous))
                {
                    _points.Add(key, record);
                    results.Add(new(record.RecordId, DistinguishedInsertKind.Accepted));
                    continue;
                }
                if (previous.WalkId == record.WalkId ||
                    previous.Alpha == record.Alpha && previous.Beta == record.Beta)
                {
                    results.Add(new(record.RecordId, DistinguishedInsertKind.DuplicateState, null, previous.RecordId));
                    continue;
                }
                if (CollisionResolver.TryResolve(_subgroup, _target, previous.ToState(_subgroup.Curve), state, out var recovered))
                {
                    _accepted ??= recovered;
                    results.Add(new(record.RecordId, DistinguishedInsertKind.InformativeCollision, recovered, previous.RecordId));
                }
                else results.Add(new(record.RecordId, DistinguishedInsertKind.UninformativeCollision, null, previous.RecordId));
            }
        }
        return ValueTask.FromResult(new DistinguishedBatchResult(results));
    }
}

public sealed class DurableFileDistinguishedPointStore : IDistinguishedPointStore, IAsyncDisposable
{
    private readonly string _path;
    private readonly InMemoryDistinguishedPointStore _inner;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public DurableFileDistinguishedPointStore(string path, PrimeSubgroup subgroup, WeierstrassPoint target)
    {
        _path = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(_path) ?? throw new ArgumentException("Durable path needs a directory.", nameof(path)));
        _inner = new(subgroup, target);
        if (!File.Exists(_path)) return;
        foreach (var line in File.ReadLines(_path).Where(line => !string.IsNullOrWhiteSpace(line)))
        {
            var persisted = JsonSerializer.Deserialize<PersistedBatch>(line) ?? throw new InvalidDataException("Invalid durable DP log.");
            var batch = new CompressedDistinguishedPointBatch(persisted.SchemaVersion, persisted.Compression,
                persisted.RecordCount, persisted.PayloadSha256, Convert.FromBase64String(persisted.PayloadBase64));
            _inner.SubmitAsync(batch, CancellationToken.None).AsTask().GetAwaiter().GetResult();
        }
    }

    public int StoredPointCount => _inner.StoredPointCount;
    public BigInteger? AcceptedDiscreteLog => _inner.AcceptedDiscreteLog;

    public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var line = JsonSerializer.Serialize(new PersistedBatch(batch.SchemaVersion, batch.Compression,
                batch.RecordCount, batch.PayloadSha256, Convert.ToBase64String(batch.Payload)));
            await File.AppendAllTextAsync(_path, line + Environment.NewLine, Encoding.UTF8, cancellationToken).ConfigureAwait(false);
            return await _inner.SubmitAsync(batch, cancellationToken).ConfigureAwait(false);
        }
        finally { _gate.Release(); }
    }

    public ValueTask DisposeAsync() { _gate.Dispose(); return ValueTask.CompletedTask; }
    private sealed record PersistedBatch(string SchemaVersion, string Compression, int RecordCount,
        string PayloadSha256, string PayloadBase64);
}
