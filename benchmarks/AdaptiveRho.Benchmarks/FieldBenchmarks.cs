using System.Globalization;
using System.Numerics;
using AdaptiveRho.FieldArithmetic;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Jobs;

namespace AdaptiveRho.Benchmarks;

[MemoryDiagnoser]
[JsonExporterAttribute.Full]
[MarkdownExporter]
[SimpleJob(RuntimeMoniker.Net80, launchCount: 1, warmupCount: 3, iterationCount: 8)]
public class FieldBenchmarks
{
    private static readonly IReadOnlyDictionary<int, string> PrimeByBits = new Dictionary<int, string>
    {
        [31] = "2147483647",
        [61] = "2305843009213693951",
        [127] = "170141183460469231731687303715884105727",
        [255] = "57896044618658097711785492504343953926634992332820282019728792003956564819949",
    };

    private CanonicalBigIntegerFieldArithmetic _canonical = null!;
    private MontgomeryBigIntegerFieldArithmetic _montgomery = null!;
    private BackendFieldElement _canonicalA;
    private BackendFieldElement _canonicalB;
    private BackendFieldElement _montgomeryA;
    private BackendFieldElement _montgomeryB;

    [Params(31, 61, 127, 255)]
    public int Bits { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        var prime = BigInteger.Parse(PrimeByBits[Bits], CultureInfo.InvariantCulture);
        var modulus = new PrimeModulus(prime);
        _canonical = new CanonicalBigIntegerFieldArithmetic(modulus);
        _montgomery = new MontgomeryBigIntegerFieldArithmetic(modulus);
        var a = prime / 3 + 17;
        var b = prime / 5 + 29;
        _canonicalA = _canonical.Create(a);
        _canonicalB = _canonical.Create(b);
        _montgomeryA = _montgomery.Create(a);
        _montgomeryB = _montgomery.Create(b);
    }

    [Benchmark(Baseline = true)] public BackendFieldElement CanonicalAdd() => _canonical.Add(_canonicalA, _canonicalB);
    [Benchmark] public BackendFieldElement MontgomeryAdd() => _montgomery.Add(_montgomeryA, _montgomeryB);
    [Benchmark] public BackendFieldElement CanonicalMultiply() => _canonical.Multiply(_canonicalA, _canonicalB);
    [Benchmark] public BackendFieldElement MontgomeryMultiply() => _montgomery.Multiply(_montgomeryA, _montgomeryB);
    [Benchmark] public BackendFieldElement CanonicalSquare() => _canonical.Square(_canonicalA);
    [Benchmark] public BackendFieldElement MontgomerySquare() => _montgomery.Square(_montgomeryA);
    [Benchmark] public BackendFieldElement CanonicalInverse() => _canonical.Inverse(_canonicalA);
    [Benchmark] public BackendFieldElement MontgomeryInverse() => _montgomery.Inverse(_montgomeryA);
}
