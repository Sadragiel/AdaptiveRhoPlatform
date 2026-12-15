using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Parallel;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Experiments;

public static class Chapter4FullTransition
{
    private const int BatchSize = 8;
    private const int DistinguishedBits = 8;
    private const int WarmupBatches = 3;
    private const int SetupReplicates = 3;
    private static readonly JsonSerializerOptions Options = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static readonly WalkArithmeticMode[] Modes =
        [WalkArithmeticMode.AffineWeierstrass, WalkArithmeticMode.JacobianWeierstrass, WalkArithmeticMode.ExtendedEdwards];

    public static void Run(string role, int bits, string input, string output)
    {
        var (count, repeats) = role switch
        {
            "qualification" => (3, 3),
            "main" => (100, 30),
            _ => throw new ArgumentException("Unrecognized measurement role.", nameof(role)),
        };
        if (bits is not (31 or 61 or 127 or 255)) throw new ArgumentOutOfRangeException(nameof(bits));
        var bytes = File.ReadAllBytes(input);
        var cohort = JsonSerializer.Deserialize<Cohort>(bytes, Options)
            ?? throw new InvalidDataException("Missing transition inputs.");
        if (cohort.SchemaVersion != "chapter4-transition-fixtures.1" || cohort.Role != role ||
            cohort.FieldBits != bits || cohort.Contexts.Length != count)
            throw new InvalidDataException("Transition input profile mismatch.");

        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        using var outputLock = new FileStream(output + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite,
            FileShare.None, bufferSize: 4096, FileOptions.DeleteOnClose);
        if (File.Exists(output)) throw new IOException("Existing measurement requires exact readback.");

        var rows = new List<Sample>(count * repeats * Modes.Length);
        var setups = new List<SetupSample>(count * Modes.Length);
        for (var index = 0; index < cohort.Contexts.Length; index++)
        {
            var fixture = cohort.Contexts[index];
            var expectedId = FormattableString.Invariant($"chapter4-transition-{role}-{bits}-{index:D3}");
            if (fixture.Index != index || fixture.Id != expectedId)
                throw new InvalidDataException("Transition context index or identity mismatch.");

            var p = Parse(fixture.P);
            var q = Parse(fixture.Q);
            if (p.GetBitLength() != bits || p % 8 != 7 || q != 65_521 || (p + 1) % q != 0 || (p + 1) / q % q == 0 ||
                fixture.Increments.Length != 8)
                throw new InvalidDataException("Invalid frozen subgroup or increment cardinality.");

            var curve = new ShortWeierstrassCurve(new PrimeModulus(p), BigInteger.One, BigInteger.Zero, new FullCurveOrder(p + 1));
            var group = new PrimeSubgroup(curve, LoadPoint(curve, fixture.Generator), new SubgroupOrder(q));
            var target = LoadPoint(curve, fixture.Target);
            var meta = new ConversionContextMetadata(new(fixture.Id), new(fixture.Id), new(fixture.Id));
            var conversion = CurveModelConverter.Analyze(curve, meta, [BigInteger.Zero], 0).Conversion
                ?? throw new InvalidDataException("Missing same-field Edwards conversion.");
            var increments = fixture.Increments.Select(entry =>
                new WalkIncrement(Parse(entry.Alpha), Parse(entry.Beta), LoadPoint(curve, entry.Point))).ToArray();

            var kernels = new RAddingWalkKernel[Modes.Length];
            var startA = Parse(fixture.StartA);
            var startB = Parse(fixture.StartB);
            PrepareKernels(index, group, target, meta, conversion, increments, kernels, setups);
            for (var warmup = 0; warmup < WarmupBatches; warmup++)
            foreach (var kernel in kernels)
                _ = Measure(kernel, startA, startB);

            for (var repeat = 0; repeat < repeats; repeat++)
            {
                var a = (startA + 73 * repeat) % q;
                var b = (startB + 149 * repeat) % q;
                Sample? reference = null;
                for (var slot = 0; slot < Modes.Length; slot++)
                {
                    var mode = (slot + index + repeat) % Modes.Length;
                    var kernel = kernels[mode];
                    var (elapsed, last, dpMask) = Measure(kernel, a, b);
                    var sample = new Sample(index, repeat, Modes[mode].ToString(), elapsed,
                        last.Point.IsIdentity ? null : Describe(last.Point), Decimal(last.A), Decimal(last.B),
                        last.LastIncrementIndex!.Value, dpMask);
                    reference ??= sample;
                    if (reference.LastPoint != sample.LastPoint || reference.A != sample.A || reference.B != sample.B ||
                        reference.Increment != sample.Increment || reference.DpMask != sample.DpMask)
                        throw new InvalidDataException("Transition/DP parity mismatch between coordinate paths.");
                    rows.Add(sample);
                }
            }
        }

        var entry = Assembly.GetEntryAssembly() ?? throw new InvalidOperationException("Entry assembly not available.");
        var assemblies = new[] { entry, typeof(Chapter4FullTransition).Assembly, typeof(RAddingWalkKernel).Assembly,
            typeof(DistinguishedPredicate).Assembly, typeof(PrimeModulus).Assembly, typeof(ShortWeierstrassCurve).Assembly };
        var code = assemblies.ToDictionary(assembly => assembly.GetName().Name!, assembly => Hash(File.ReadAllBytes(assembly.Location)));
        var report = new
        {
            schema_version = "chapter4-full-transition.1",
            role,
            field_bits = bits,
            context_count = count,
            repeats,
            batch_size = BatchSize,
            distinguished_bits = DistinguishedBits,
            warmup_batches = WarmupBatches,
            timer_hz = Stopwatch.Frequency,
            input_sha256 = Hash(bytes),
            environment = new { framework = RuntimeInformation.FrameworkDescription, os = RuntimeInformation.OSDescription,
                architecture = RuntimeInformation.ProcessArchitecture.ToString(), logical_processors = Environment.ProcessorCount },
            code_sha256 = code,
            setups,
            rows,
        };
        var temp = output + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, report, Options);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, output);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    private static void PrepareKernels(int context, PrimeSubgroup group, WeierstrassPoint target,
        ConversionContextMetadata meta, DirectCurveModelConversion conversion, WalkIncrement[] increments,
        RAddingWalkKernel[] kernels, List<SetupSample> setups)
    {
        var order = Modes.Select(mode => WalkConfiguration.Create(new(meta.ContextId.Value), meta.ContextId,
            meta.CurveId, meta.SubgroupId, WalkPartition.Sha256PointModR, mode, 202612070406,
            increments, null, null, new(8, 0))).ToArray();
        for (var slot = 0; slot < Modes.Length; slot++)
        {
            var i = (slot + context) % Modes.Length;
            kernels[i] = new(group, target, order[i], conversion);
        }

        var timings = Enumerable.Range(0, Modes.Length).Select(_ => new long[SetupReplicates]).ToArray();
        for (var rep = 0; rep < SetupReplicates; rep++)
        for (var slot = 0; slot < Modes.Length; slot++)
        {
            var i = (slot + context + rep) % Modes.Length;
            var start = Stopwatch.GetTimestamp();
            kernels[i] = new(group, target, order[i], conversion);
            timings[i][rep] = Stopwatch.GetTimestamp() - start;
        }
        for (var i = 0; i < Modes.Length; i++)
            setups.Add(new(context, Modes[i].ToString(), order[i].ConfigurationHash.Value, timings[i]));
    }

    private static (long ElapsedTicks, WalkState Last, int DpMask) Measure(RAddingWalkKernel kernel, BigInteger a, BigInteger b)
    {
        var state = kernel.CreateState(a, b);
        var mask = 0;
        var start = Stopwatch.GetTimestamp();
        for (var step = 0; step < BatchSize; step++)
        {
            state = kernel.Advance(state);
            if (DistinguishedPredicate.IsDistinguished(state.Point, DistinguishedBits)) mask |= 1 << step;
        }
        var elapsed = Stopwatch.GetTimestamp() - start;
        if (elapsed <= 0) throw new InvalidOperationException("Invalid timer observation.");
        return (elapsed, state, mask);
    }

    private static BigInteger Parse(string value) => BigInteger.Parse(value, CultureInfo.InvariantCulture);
    private static string Decimal(BigInteger value) => value.ToString(CultureInfo.InvariantCulture);
    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static Point Describe(WeierstrassPoint point) => new(Decimal(point.X.Value), Decimal(point.Y.Value));
    private static WeierstrassPoint LoadPoint(ShortWeierstrassCurve curve, Point point) => curve.Point(Parse(point.X), Parse(point.Y));

    private sealed record Point(string X, string Y);
    private sealed record Increment(string Alpha, string Beta, Point Point);
    private sealed record Fixture(int Index, string Id, string P, string Q, Point Generator, Point Target,
        string StartA, string StartB, Increment[] Increments);
    private sealed record Cohort(string SchemaVersion, string Role, int FieldBits, Fixture[] Contexts);
    private sealed record Sample(int Context, int Repeat, string Method, long ElapsedTicks, Point? LastPoint,
        string A, string B, int Increment, int DpMask);
    private sealed record SetupSample(int Context, string Method, string ConfigurationHash, long[] KernelSetupTicks);
}
