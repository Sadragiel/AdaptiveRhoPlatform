using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Runtime.ExceptionServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using AdaptiveRho.Domain;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Parallel;

public sealed record DistinguishedSearchSettings(
    int WorkerCount, int WalkCount, int DistinguishedBits, int MaxSegmentSteps,
    int BatchSize, int QueueCapacity, TimeSpan LeaseDuration, int MaxLeaseAttempts)
{
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public ulong? PairedStartSeed { get; init; }
    public DistinguishedSearchSettings Validate()
    {
        if (WorkerCount < 1 || WalkCount < 2 || DistinguishedBits is < 1 or > 63 || MaxSegmentSteps < 1 ||
            BatchSize < 1 || QueueCapacity < 1 || LeaseDuration <= TimeSpan.Zero || MaxLeaseAttempts < 1)
            throw new ArgumentOutOfRangeException(nameof(DistinguishedSearchSettings));
        return this;
    }
}

public sealed record WalkSegment(
    string SegmentId, WalkId WalkId, BigInteger StartAlpha, BigInteger StartBeta, int MaxSteps);

public sealed record SegmentLease(WalkSegment Segment, int Attempt, string WorkerId, DateTimeOffset ExpiresAt);

public interface IWalkLeaseSource
{
    ValueTask EnqueueAsync(WalkSegment segment, CancellationToken cancellationToken);
    ValueTask<SegmentLease?> AcquireAsync(string workerId, TimeSpan duration, CancellationToken cancellationToken);
    ValueTask HeartbeatAsync(SegmentLease lease, TimeSpan duration, CancellationToken cancellationToken);
    ValueTask CompleteAsync(SegmentLease lease, CancellationToken cancellationToken);
    ValueTask AbandonAsync(SegmentLease lease, CancellationToken cancellationToken);
    ValueTask<int> RecoverExpiredAsync(DateTimeOffset now, CancellationToken cancellationToken);
    int RetryCount { get; }
    int PendingCount { get; }
    bool NoPendingWork { get; }
    void CompleteAdding();
}

public sealed class InMemoryWalkLeaseSource : IWalkLeaseSource
{
    private readonly Channel<WalkSegment> _channel;
    private readonly ConcurrentDictionary<string, int> _attempts = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, SegmentLease> _active = new(StringComparer.Ordinal);
    private int _retries;
    private int _outstanding;
    private int _addingCompleted;
    private readonly TaskCompletionSource _addingSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public InMemoryWalkLeaseSource(int capacity)
    {
        _channel = Channel.CreateBounded<WalkSegment>(new BoundedChannelOptions(capacity)
        { FullMode = BoundedChannelFullMode.Wait, SingleReader = false, SingleWriter = true });
    }

    public int RetryCount => Volatile.Read(ref _retries);
    public int PendingCount => _channel.Reader.CanCount ? _channel.Reader.Count : 0;
    public bool NoPendingWork => Volatile.Read(ref _addingCompleted) != 0 && _channel.Reader.CanCount && _channel.Reader.Count == 0;
    public async ValueTask EnqueueAsync(WalkSegment segment, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _outstanding);
        try { await _channel.Writer.WriteAsync(segment, cancellationToken).ConfigureAwait(false); }
        catch { Interlocked.Decrement(ref _outstanding); throw; }
    }

    public async ValueTask<SegmentLease?> AcquireAsync(string workerId, TimeSpan duration, CancellationToken cancellationToken)
    {
        while (true)
        {
            if (!_channel.Reader.TryRead(out var segment))
            {
                if (Volatile.Read(ref _addingCompleted) != 0) return null;
                var available = _channel.Reader.WaitToReadAsync(cancellationToken).AsTask();
                var completed = await Task.WhenAny(available, _addingSignal.Task).ConfigureAwait(false);
                if (completed == _addingSignal.Task && !_channel.Reader.TryRead(out segment)) return null;
                if (completed == available && !await available.ConfigureAwait(false)) return null;
                if (segment is null && !_channel.Reader.TryRead(out segment)) continue;
            }
            var attempt = _attempts.AddOrUpdate(segment.SegmentId, 1, (_, value) => value + 1);
            var lease = new SegmentLease(segment, attempt, workerId, DateTimeOffset.UtcNow + duration);
            _active[segment.SegmentId] = lease;
            return lease;
        }
    }

    public ValueTask HeartbeatAsync(SegmentLease lease, TimeSpan duration, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!_active.TryGetValue(lease.Segment.SegmentId, out var current) || current.Attempt != lease.Attempt)
            throw new InvalidOperationException("Heartbeat does not own the active lease.");
        if (!_active.TryUpdate(lease.Segment.SegmentId, lease with { ExpiresAt = DateTimeOffset.UtcNow + duration }, current))
            throw new InvalidOperationException("Lease changed while applying heartbeat.");
        return ValueTask.CompletedTask;
    }

    public ValueTask CompleteAsync(SegmentLease lease, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var removed = TryRemoveOwnedLease(lease);
        if (!removed) return ValueTask.CompletedTask;
        if (Interlocked.Decrement(ref _outstanding) == 0 && Volatile.Read(ref _addingCompleted) != 0)
            _channel.Writer.TryComplete();
        return ValueTask.CompletedTask;
    }

    public async ValueTask AbandonAsync(SegmentLease lease, CancellationToken cancellationToken)
    {
        var removed = TryRemoveOwnedLease(lease);
        if (!removed) return;
        Interlocked.Increment(ref _retries);
        await _channel.Writer.WriteAsync(lease.Segment, cancellationToken).ConfigureAwait(false);
    }

    public async ValueTask<int> RecoverExpiredAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var recovered = 0;
        foreach (var pair in _active.ToArray().Where(item => item.Value.ExpiresAt <= now))
        {
            if (!((ICollection<KeyValuePair<string, SegmentLease>>)_active).Remove(pair)) continue;
            Interlocked.Increment(ref _retries);
            await _channel.Writer.WriteAsync(pair.Value.Segment, cancellationToken).ConfigureAwait(false);
            recovered++;
        }
        return recovered;
    }

    public void CompleteAdding()
    {
        Volatile.Write(ref _addingCompleted, 1);
        _addingSignal.TrySetResult();
        if (Volatile.Read(ref _outstanding) == 0) _channel.Writer.TryComplete();
    }

    private bool TryRemoveOwnedLease(SegmentLease lease)
    {
        while (_active.TryGetValue(lease.Segment.SegmentId, out var current))
        {
            if (current.Attempt != lease.Attempt || current.WorkerId != lease.WorkerId) return false;
            if (((ICollection<KeyValuePair<string, SegmentLease>>)_active)
                .Remove(new(lease.Segment.SegmentId, current))) return true;
        }
        return false;
    }
}

public sealed record DistinguishedSearchMetrics(
    long Steps, int SubmittedPoints, int StoredPoints, int RetryDeliveries, int DuplicateStates,
    int InformativeCollisions, int UninformativeCollisions, int LeaseRetries, int InjectedFailures,
    double ElapsedSeconds, double StepsPerSecond, double DistinguishedRate,
    double DistinguishedPerSecond, int PeakQueueDepth, int QueueCapacity,
    double MeanStoreLatencyMilliseconds, long ManagedMemoryBytes, double RestartRate);

public sealed record DistinguishedSearchResult(
    BigInteger? DiscreteLog, DistinguishedSearchMetrics Metrics, string LogicalSignature)
{
    // Opt-in pilot export; do not mutate historical serialized result contracts.
    [System.Text.Json.Serialization.JsonIgnore]
    public double? FirstVerifiedObservationSeconds { get; init; }
    [System.Text.Json.Serialization.JsonIgnore]
    public double? DrainAfterObservationSeconds => FirstVerifiedObservationSeconds is { } first
        ? Math.Max(0, Metrics.ElapsedSeconds - first) : null;
}

public sealed class ParallelDistinguishedSearchEngine
{
    private readonly RAddingWalkKernel _kernel;
    private readonly DistinguishedPointScope _scope;
    private readonly DistinguishedSearchSettings _settings;
    private readonly IDistinguishedPointStore _store;
    private readonly IWalkLeaseSource _leases;
    private readonly Func<SegmentLease, bool>? _injectFailure;
    private readonly int _partitionIndex;
    private readonly int _partitionCount;
    private readonly SearchTelemetryOptions? _telemetry;

    public ParallelDistinguishedSearchEngine(RAddingWalkKernel kernel, DistinguishedPointScope scope,
        DistinguishedSearchSettings settings, IDistinguishedPointStore store,
        IWalkLeaseSource? leases = null,
        Func<SegmentLease, bool>? injectFailure = null, int partitionIndex = 0, int partitionCount = 1,
        SearchTelemetryOptions? telemetry = null)
    {
        _kernel = kernel ?? throw new ArgumentNullException(nameof(kernel));
        _scope = scope ?? throw new ArgumentNullException(nameof(scope));
        _settings = settings.Validate();
        _store = store ?? throw new ArgumentNullException(nameof(store));
        _leases = leases ?? new InMemoryWalkLeaseSource(_settings.QueueCapacity);
        if (scope.ContextId != kernel.Configuration.ContextId || scope.CurveId != kernel.Configuration.CurveId ||
            scope.SubgroupId != kernel.Configuration.SubgroupId || scope.ConfigurationHash != kernel.Configuration.ConfigurationHash)
            throw new ArgumentException("Search scope does not match the walk configuration.", nameof(scope));
        _injectFailure = injectFailure;
        if (partitionCount is < 1 or > 2 || partitionIndex < 0 || partitionIndex >= partitionCount)
            throw new ArgumentOutOfRangeException(nameof(partitionIndex));
        _partitionIndex = partitionIndex;
        _partitionCount = partitionCount;
        _telemetry = telemetry?.Validate();
    }

    public async Task<DistinguishedSearchResult> RunAsync(CancellationToken cancellationToken = default)
    {
        var timer = Stopwatch.StartNew();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        using var recoveryStop = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        using var telemetryStop = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var counters = new Counters { StartedAt = Stopwatch.GetTimestamp() };
        ObserveVerifiedSolution(counters);
        long telemetrySequence = 0;
        ExceptionDispatchInfo? firstFault = null;
        ExceptionDispatchInfo? unexpectedCancellation = null;
        // Observe every stage, including producer/recovery faults. Record the
        // cause before cancelling peers; their secondary cancellation must not
        // replace it. The adapters must honour cancellation (the process host
        // additionally enforces a hard deadline for uncooperative dependencies).
        async Task ObserveStageAsync(Func<Task> run, CancellationToken token)
        {
            try { await run().ConfigureAwait(false); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            catch (Exception error)
            {
                var captured = ExceptionDispatchInfo.Capture(error);
                if (error is OperationCanceledException)
                    Interlocked.CompareExchange(ref unexpectedCancellation, captured, null);
                else
                    Interlocked.CompareExchange(ref firstFault, captured, null);
                stop.Cancel();
            }
        }
        async Task ProduceAndCompleteAsync()
        {
            await ProduceAsync(stop.Token).ConfigureAwait(false);
            _leases.CompleteAdding();
        }
        async Task PublishTelemetryAsync(bool final, CancellationToken token)
        {
            if (_telemetry is null) return;
            // Reserve the final slot. Exceeding a configured reporting envelope
            // fails explicitly rather than silently discarding observations.
            if (telemetrySequence >= _telemetry.MaximumSamples - (final ? 0 : 1))
                throw new InvalidOperationException("Worker telemetry envelope exhausted.");
            var sample = new DistinguishedSearchTelemetry(telemetrySequence++, _scope.ExperimentId.Value,
                _scope.ConfigurationHash.Value, timer.Elapsed.TotalSeconds, Interlocked.Read(ref counters.Steps),
                Volatile.Read(ref counters.Submitted), _leases.PendingCount, _settings.QueueCapacity, _leases.RetryCount,
                Volatile.Read(ref counters.Failures), Volatile.Read(ref counters.Informative), Volatile.Read(ref counters.Uninformative),
                GC.GetTotalMemory(false), Volatile.Read(ref counters.StoreSubmissions),
                Interlocked.Read(ref counters.StoreLatencyTicks) * 1000d / Stopwatch.Frequency, final);
            await _telemetry.Publish(sample, token).ConfigureAwait(false);
        }
        async Task ReportAsync()
        {
            if (_telemetry is null) return;
            while (true)
            {
                await Task.Delay(_telemetry.Interval, telemetryStop.Token).ConfigureAwait(false);
                // Finishing computation stops the NEXT tick, not a frame already
                // awaiting durable acknowledgement. Otherwise its late ACK could
                // be consumed by the final frame, or its counters be lost.
                await PublishTelemetryAsync(false, stop.Token).ConfigureAwait(false);
            }
        }
        var reporting = ObserveStageAsync(ReportAsync, telemetryStop.Token);
        var producer = ObserveStageAsync(ProduceAndCompleteAsync, stop.Token);
        var recovery = ObserveStageAsync(() => RecoverExpiredLeasesAsync(recoveryStop.Token), recoveryStop.Token);
        var workers = Enumerable.Range(0, _settings.WorkerCount)
            .Select(index => ObserveStageAsync(() => WorkAsync($"worker-{index:D4}", counters, stop), stop.Token)).ToArray();
        try
        {
            await Task.WhenAll(workers.Append(producer)).ConfigureAwait(false);
        }
        finally
        {
            recoveryStop.Cancel();
            telemetryStop.Cancel();
            await Task.WhenAll(recovery, reporting).ConfigureAwait(false);
        }
        firstFault?.Throw();
        unexpectedCancellation?.Throw();
        cancellationToken.ThrowIfCancellationRequested();
        timer.Stop();
        var elapsed = timer.Elapsed.TotalSeconds;
        var metrics = new DistinguishedSearchMetrics(counters.Steps, counters.Submitted, _store.StoredPointCount,
            counters.RetryDeliveries, counters.DuplicateStates, counters.Informative, counters.Uninformative,
            _leases.RetryCount, counters.Failures, elapsed, elapsed > 0 ? counters.Steps / elapsed : 0,
            counters.Steps > 0 ? (double)counters.Submitted / counters.Steps : 0,
            elapsed > 0 ? counters.Submitted / elapsed : 0, counters.PeakQueueDepth, _settings.QueueCapacity,
            counters.StoreSubmissions > 0 ? counters.StoreLatencyTicks * 1000d / Stopwatch.Frequency / counters.StoreSubmissions : 0,
            GC.GetTotalMemory(false), elapsed > 0 ? _leases.RetryCount / elapsed : 0);
        var solution = _store.AcceptedDiscreteLog;
        var logical = string.Join('|', solution?.ToString(CultureInfo.InvariantCulture) ?? "none", metrics.Steps,
            metrics.SubmittedPoints, metrics.StoredPoints, metrics.RetryDeliveries, metrics.DuplicateStates,
            metrics.InformativeCollisions, metrics.UninformativeCollisions, metrics.LeaseRetries,
            _scope.Key, _settings.DistinguishedBits, _settings.MaxSegmentSteps, _settings.WalkCount);
        var signature = "sha256:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(logical))).ToLowerInvariant();
        await PublishTelemetryAsync(true, cancellationToken).ConfigureAwait(false);
        var firstVerified = Interlocked.Read(ref counters.FirstVerifiedAt);
        return new(solution, metrics, signature)
        {
            FirstVerifiedObservationSeconds = firstVerified == 0 ? null :
                Math.Max(0, (firstVerified - counters.StartedAt) / (double)Stopwatch.Frequency),
        };
    }

    private async Task ProduceAsync(CancellationToken cancellationToken)
    {
        for (var index = _partitionIndex; index < _settings.WalkCount; index += _partitionCount)
        {
            var walkId = new WalkId($"walk-{index:D8}");
            var (a, b) = DeterministicStart(walkId);
            await _leases.EnqueueAsync(new($"segment-{index:D8}-0000", walkId, a, b, _settings.MaxSegmentSteps), cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private async Task RecoverExpiredLeasesAsync(CancellationToken cancellationToken)
    {
        var interval = TimeSpan.FromMilliseconds(Math.Clamp(_settings.LeaseDuration.TotalMilliseconds / 2, 1, 100));
        while (true)
        {
            await Task.Delay(interval, cancellationToken).ConfigureAwait(false);
            await _leases.RecoverExpiredAsync(DateTimeOffset.UtcNow, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task WorkAsync(string workerId, Counters counters, CancellationTokenSource stop)
    {
        var batch = new List<(DistinguishedPointRecord Record, SegmentLease Lease)>(_settings.BatchSize);
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var lease = await _leases.AcquireAsync(workerId, _settings.LeaseDuration, stop.Token).ConfigureAwait(false);
                if (lease is null) break;
                counters.ObserveQueue(_leases.PendingCount);
                try
                {
                    if (lease.Attempt > _settings.MaxLeaseAttempts)
                        throw new InvalidOperationException("Segment exceeded maximum lease attempts.");
                    if (_injectFailure?.Invoke(lease) == true)
                    {
                        Interlocked.Increment(ref counters.Failures);
                        throw new InjectedWorkerFailureException();
                    }
                    var (record, steps) = Execute(lease);
                    Interlocked.Add(ref counters.Steps, steps);
                    await _leases.HeartbeatAsync(lease, _settings.LeaseDuration, stop.Token).ConfigureAwait(false);
                    if (record is null) await _leases.CompleteAsync(lease, stop.Token).ConfigureAwait(false);
                    else batch.Add((record, lease));
                    if (batch.Count >= _settings.BatchSize || batch.Count > 0 && _leases.NoPendingWork)
                        await FlushAsync(batch, counters, stop).ConfigureAwait(false);
                }
                catch (InjectedWorkerFailureException)
                {
                    await _leases.AbandonAsync(lease, stop.Token).ConfigureAwait(false);
                }
            }
            if (batch.Count > 0 && !stop.IsCancellationRequested) await FlushAsync(batch, counters, stop).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }

    private (DistinguishedPointRecord? Record, int Steps) Execute(SegmentLease lease)
    {
        var segment = lease.Segment;
        var state = _kernel.CreateState(segment.StartAlpha, segment.StartBeta);
        for (var step = 1; step <= segment.MaxSteps; step++)
        {
            state = _kernel.Advance(state);
            if (!DistinguishedPredicate.IsDistinguished(state.Point, _settings.DistinguishedBits)) continue;
            var prototype = new DistinguishedPointRecord
            {
                ExperimentId = _scope.ExperimentId.Value, ContextId = _scope.ContextId.Value,
                CurveId = _scope.CurveId.Value, SubgroupId = _scope.SubgroupId.Value,
                ConfigurationHash = _scope.ConfigurationHash.Value, WalkId = segment.WalkId.Value,
                WorkerId = lease.WorkerId, SegmentId = segment.SegmentId, LeaseAttempt = lease.Attempt,
                X = state.Point.X.Value.ToString(CultureInfo.InvariantCulture),
                Y = state.Point.Y.Value.ToString(CultureInfo.InvariantCulture),
                Alpha = state.A.ToString(CultureInfo.InvariantCulture), Beta = state.B.ToString(CultureInfo.InvariantCulture),
                SegmentStartAlpha = segment.StartAlpha.ToString(CultureInfo.InvariantCulture),
                SegmentStartBeta = segment.StartBeta.ToString(CultureInfo.InvariantCulture),
                SegmentSteps = step, StepCount = step, DistinguishedBits = _settings.DistinguishedBits,
                RecordId = string.Empty,
            };
            return (prototype with { RecordId = DistinguishedPointRecord.ComputeRecordId(prototype) }, step);
        }
        return (null, segment.MaxSteps);
    }

    private async Task FlushAsync(List<(DistinguishedPointRecord Record, SegmentLease Lease)> records,
        Counters counters, CancellationTokenSource stop)
    {
        var count = records.Count;
        foreach (var item in records)
            await _leases.HeartbeatAsync(item.Lease, _settings.LeaseDuration, stop.Token).ConfigureAwait(false);
        var storeStarted = Stopwatch.GetTimestamp();
        var response = await _store.SubmitAsync(
            DistinguishedPointBatchCodec.Encode(records.Select(item => item.Record).ToArray()), stop.Token).ConfigureAwait(false);
        ObserveVerifiedSolution(counters);
        Interlocked.Add(ref counters.StoreLatencyTicks, Stopwatch.GetTimestamp() - storeStarted);
        Interlocked.Increment(ref counters.StoreSubmissions);
        Interlocked.Add(ref counters.Submitted, count);
        foreach (var item in response.Results)
        {
            if (item.Kind == DistinguishedInsertKind.RetryDuplicateDelivery) Interlocked.Increment(ref counters.RetryDeliveries);
            if (item.Kind == DistinguishedInsertKind.DuplicateState) Interlocked.Increment(ref counters.DuplicateStates);
            if (item.Kind == DistinguishedInsertKind.InformativeCollision) Interlocked.Increment(ref counters.Informative);
            if (item.Kind == DistinguishedInsertKind.UninformativeCollision) Interlocked.Increment(ref counters.Uninformative);
        }
        foreach (var item in records)
            await _leases.CompleteAsync(item.Lease, stop.Token).ConfigureAwait(false);
        records.Clear();
        // Drain the already bounded deterministic work set after finding a
        // solution. This makes logical metrics independent of wall-clock race
        // order; external cancellation still stops all workers immediately.
    }

    private (BigInteger A, BigInteger B) DeterministicStart(WalkId walkId)
    {
        static byte[] Part(string value)
        {
            var data = Encoding.UTF8.GetBytes(value);
            var result = new byte[4 + data.Length];
            System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(result, data.Length);
            data.CopyTo(result, 4);
            return result;
        }
        var parts = _settings.PairedStartSeed is { } pairedSeed
            ? new[] { "pilot-paired-start.1", _scope.ContextId.Value, "dp-walk", walkId.Value,
                pairedSeed.ToString(CultureInfo.InvariantCulture) }
            : new[] { _kernel.Configuration.SchemaVersion, _scope.ExperimentId.Value,
            _scope.ConfigurationHash.Value, "dp-walk", walkId.Value,
            _kernel.Configuration.RootSeed.ToString(CultureInfo.InvariantCulture) };
        var material = parts.SelectMany(value => Part(value)).ToArray();
        var first = SHA256.HashData(material);
        var second = SHA256.HashData(first.Concat(material).ToArray());
        var q = _kernel.Subgroup.Order.Value;
        var a = new BigInteger(first, isUnsigned: true, isBigEndian: true) % q;
        var b = new BigInteger(second, isUnsigned: true, isBigEndian: true) % q;
        if (a.IsZero && b.IsZero) a = BigInteger.One;
        return (a, b);
    }

    private sealed class Counters
    {
        public long StartedAt; public long FirstVerifiedAt;
        public long Steps; public int Submitted; public int RetryDeliveries; public int DuplicateStates;
        public int Informative; public int Uninformative; public int Failures;
        public long StoreLatencyTicks; public int StoreSubmissions; public int PeakQueueDepth;
        public void ObserveQueue(int value)
        {
            var current = Volatile.Read(ref PeakQueueDepth);
            while (value > current)
            {
                var observed = Interlocked.CompareExchange(ref PeakQueueDepth, value, current);
                if (observed == current) break;
                current = observed;
            }
        }
    }

    private void ObserveVerifiedSolution(Counters counters)
    {
        if (Interlocked.Read(ref counters.FirstVerifiedAt) != 0 || _store.AcceptedDiscreteLog is not { } scalar) return;
        if (scalar < 0 || scalar >= _kernel.Subgroup.Order.Value ||
            !_kernel.Subgroup.Curve.Multiply(_kernel.Subgroup.Generator, scalar).Equals(_kernel.Target))
            throw new InvalidDataException("Store returned an unverified discrete logarithm.");
        Interlocked.CompareExchange(ref counters.FirstVerifiedAt, Stopwatch.GetTimestamp(), 0);
    }
    private sealed class InjectedWorkerFailureException : Exception;
}
