using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Experiments;

/// <summary>Chapter 4.5 isolated point addition on paired operands.</summary>
public static class Chapter4PointAddition
{
    private const int BatchSize = 256;
    private const int WarmupBatches = 3;
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static readonly Dictionary<int, string> Primes = new()
    {
        [31] = "2147483647",
        [61] = "2305843009213693951",
        [127] = "170141183460469231731687303715884105727",
        [255] = "57896044618658097711785492504343953926634992332820282019728792003956564819949",
    };

    public static void Run(int bits, string role, string output)
    {
        var (contextCount, repeats) = role switch
        {
            "qualification" => (2, 3),
            "main" => (100, 30),
            _ => throw new ArgumentException("Expected qualification or main.", nameof(role)),
        };
        if (!Primes.TryGetValue(bits, out var prime))
            throw new ArgumentOutOfRangeException(nameof(bits));

        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        if (File.Exists(output)) throw new IOException("Measurement already exists; verify it before resuming.");

        var lockPath = output + ".lock";
        using var outputLock = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite,
            FileShare.None, bufferSize: 4096, FileOptions.DeleteOnClose);
        if (File.Exists(output)) throw new IOException("Measurement already exists; verify it before resuming.");

        var modulus = new PrimeModulus(BigInteger.Parse(prime, CultureInfo.InvariantCulture));
        var contexts = new List<Fixture>(contextCount);
        var rows = new List<Sample>(contextCount * repeats * 4);
        for (var index = 0; index < contextCount; index++)
        {
            var (fixture, measure) = Prepare(modulus, bits, role, index);
            contexts.Add(fixture);
            for (var i = 0; i < WarmupBatches; i++)
            foreach (var method in measure)
                _ = method.Run();

            for (var repeat = 0; repeat < repeats; repeat++)
            for (var position = 0; position < measure.Length; position++)
            {
                var method = measure[(position + index + repeat) % measure.Length];
                rows.Add(new(index, repeat, method.Name, method.Run()));
            }
        }

        var entry = Assembly.GetEntryAssembly() ?? throw new InvalidOperationException("Entry assembly unavailable.");
        var code = new[] { entry, typeof(Chapter4PointAddition).Assembly, typeof(ShortWeierstrassCurve).Assembly,
            typeof(PrimeModulus).Assembly, typeof(Sha256CounterRandomSource).Assembly }
            .Distinct().ToDictionary(assembly => assembly.GetName().Name!,
                assembly => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(assembly.Location))).ToLowerInvariant());
        var result = new
        {
            schema_version = "chapter4-point-addition.1",
            role,
            field_bits = bits,
            prime,
            context_count = contextCount,
            repeats,
            batch_size = BatchSize,
            warmup_batches = WarmupBatches,
            timer_hz = Stopwatch.Frequency,
            environment = new { framework = RuntimeInformation.FrameworkDescription, os = RuntimeInformation.OSDescription,
                architecture = RuntimeInformation.ProcessArchitecture.ToString(), logical_processors = Environment.ProcessorCount },
            code_sha256 = code,
            contexts,
            rows,
        };
        var temp = output + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, result, JsonOptions);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, output);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    private static (Fixture, Measurement[]) Prepare(PrimeModulus modulus, int bits, string role, int index)
    {
        var id = FormattableString.Invariant($"chapter4-addition-{role}-{bits}-{index:D3}");
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes(id));
        var conversion = DirectConvertibleContextGenerator.Generate(modulus, new(new(id), new(id), new(id)), random);
        var curve = conversion.Weierstrass;
        var edwards = conversion.Edwards;
        var jacobian = new JacobianWeierstrassArithmetic(curve);
        var extended = new ExtendedEdwardsArithmetic(edwards);
        var left = FindPoint(conversion, random);
        for (var attempt = 0; attempt < 64; attempt++)
        {
            var right = FindPoint(conversion, random);
            if (left.W.Equals(right.W) || left.W.Equals(curve.Negate(right.W))) continue;
            var expected = curve.Add(left.W, right.W);
            var expectedEdwards = conversion.ToEdwards(expected).Point;
            if (expected.IsIdentity || expectedEdwards is null) continue;

            var j = jacobian.FromAffine(left.W);
            var jIncrement = jacobian.Precompute(right.W);
            var e = extended.FromAffine(left.E);
            var eIncrement = extended.Precompute(right.E);
            var measurements = new Measurement[]
            {
                new("weierstrass_affine", () => Time(() => curve.Add(left.W, right.W), value => value.Equals(expected))),
                new("jacobian_mixed", () => Time(() => jacobian.AddMixed(j, jIncrement), value => jacobian.ToAffine(value).Equals(expected))),
                new("edwards_affine", () => Time(() => edwards.Add(left.E, right.E), value => value.Equals(expectedEdwards))),
                new("edwards_extended", () => Time(() => extended.AddMixed(e, eIncrement), value => extended.ToAffine(value).Equals(expectedEdwards))),
            };
            return (new(index, id, Invariant(curve.A.Value), Invariant(curve.B.Value), Describe(left.W),
                Describe(right.W), Describe(expected)), measurements);
        }
        throw new InvalidOperationException("No comparable non-exceptional operands found.");
    }

    private static (WeierstrassPoint W, EdwardsPoint E) FindPoint(
        DirectCurveModelConversion conversion, Sha256CounterRandomSource random)
    {
        var curve = conversion.Weierstrass;
        for (var attempt = 0; attempt < 256; attempt++)
        {
            var x = new FieldElement(random.NextBigInteger(curve.Modulus.Value), curve.Modulus);
            if (!(x.Pow(3) + curve.A * x + curve.B).TrySquareRoot(out var y) || y.IsZero) continue;
            if (random.NextBigInteger(2).IsOne) y = -y;
            var point = curve.Point(x.Value, y.Value);
            if (conversion.ToEdwards(point).Point is { } mapped) return (point, mapped);
        }
        throw new InvalidOperationException("No affine operand found within the frozen attempt limit.");
    }

    private static long Time<T>(Func<T> operation, Func<T, bool> parity)
    {
        // Capture only the addition loop. The result escapes the timed loop and
        // projective readback and parity run after the last timestamp.
        T result = default!;
        var started = Stopwatch.GetTimestamp();
        for (var i = 0; i < BatchSize; i++)
            result = operation();
        var elapsed = Stopwatch.GetTimestamp() - started;
        if (elapsed <= 0 || !parity(result)) throw new InvalidOperationException("Point-addition verification failed.");
        return elapsed;
    }

    private static string Invariant(BigInteger value) => value.ToString(CultureInfo.InvariantCulture);
    private static Point Describe(WeierstrassPoint value) => new(Invariant(value.X.Value), Invariant(value.Y.Value));

    private sealed record Point(string X, string Y);
    private sealed record Fixture(int Index, string Id, string A, string B, Point Left, Point Right, Point Sum);
    private sealed record Sample(int Context, int Repeat, string Method, long ElapsedTicks);
    private sealed record Measurement(string Name, Func<long> Run);
}
