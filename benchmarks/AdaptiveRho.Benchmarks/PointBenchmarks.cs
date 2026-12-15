using System.Globalization;
using System.Numerics;
using System.Text;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Jobs;

namespace AdaptiveRho.Benchmarks;

[MemoryDiagnoser]
[JsonExporterAttribute.Full]
[MarkdownExporter]
[SimpleJob(RuntimeMoniker.Net80, launchCount: 1, warmupCount: 3, iterationCount: 8)]
public class PointBenchmarks
{
    private static readonly IReadOnlyDictionary<int, string> PrimeByBits = new Dictionary<int, string>
    {
        [31] = "2147483647",
        [61] = "2305843009213693951",
        [127] = "170141183460469231731687303715884105727",
        [255] = "57896044618658097711785492504343953926634992332820282019728792003956564819949",
    };
    private static readonly BigInteger Scalar = BigInteger.Parse("20015998343868", CultureInfo.InvariantCulture);

    private ShortWeierstrassCurve _weierstrass = null!;
    private WeierstrassPoint _wState = null!;
    private WeierstrassPoint _wIncrement = null!;
    private TwistedEdwardsCurve _edwards = null!;
    private EdwardsPoint _eState = null!;
    private EdwardsPoint _eIncrement = null!;
    private JacobianWeierstrassArithmetic _jacobian = null!;
    private JacobianWeierstrassPoint _jState = null!;
    private JacobianAffineIncrement _jIncrement = null!;
    private ExtendedEdwardsArithmetic _extended = null!;
    private ExtendedEdwardsPoint _xState = null!;
    private EdwardsAffineIncrement _xIncrement = null!;

    [Params(31, 61, 127, 255)]
    public int Bits { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        var prime = BigInteger.Parse(PrimeByBits[Bits], CultureInfo.InvariantCulture);
        var modulus = new PrimeModulus(prime);
        var metadata = new ConversionContextMetadata(
            new ContextId($"benchmark-{Bits}"),
            new CurveId($"benchmark-curve-{Bits}"),
            new SubgroupId($"benchmark-subgroup-{Bits}"));
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes($"step04-benchmark-{Bits}"));

        for (var contextAttempt = 0; contextAttempt < 64; contextAttempt++)
        {
            var conversion = DirectConvertibleContextGenerator.Generate(modulus, metadata, random);
            for (var xValue = BigInteger.Zero; xValue < 4096; xValue++)
            {
                var x = new FieldElement(xValue, modulus);
                var rhs = x.Pow(3) + conversion.Weierstrass.A * x + conversion.Weierstrass.B;
                if (!rhs.TrySquareRoot(out var y)) continue;
                var state = conversion.Weierstrass.Point(x.Value, y.Value);
                var increment = conversion.Weierstrass.DoublePoint(state);
                if (state.IsIdentity || increment.IsIdentity || state.Equals(increment)) continue;
                var mappedState = conversion.ToEdwards(state);
                var mappedIncrement = conversion.ToEdwards(increment);
                if (mappedState.Point is null || mappedIncrement.Point is null) continue;

                try
                {
                    var expectedW = conversion.Weierstrass.Add(state, increment);
                    var expectedE = conversion.Edwards.Add(mappedState.Point, mappedIncrement.Point);
                    var jacobian = new JacobianWeierstrassArithmetic(conversion.Weierstrass);
                    var extended = new ExtendedEdwardsArithmetic(conversion.Edwards);
                    var jState = jacobian.FromAffine(state);
                    var jIncrement = jacobian.Precompute(increment);
                    var xState = extended.FromAffine(mappedState.Point);
                    var xIncrement = extended.Precompute(mappedIncrement.Point);
                    if (!jacobian.ToAffine(jacobian.AddMixed(jState, jIncrement)).Equals(expectedW) ||
                        !extended.ToAffine(extended.AddMixed(xState, xIncrement)).Equals(expectedE)) continue;

                    _weierstrass = conversion.Weierstrass;
                    _wState = state;
                    _wIncrement = increment;
                    _edwards = conversion.Edwards;
                    _eState = mappedState.Point;
                    _eIncrement = mappedIncrement.Point;
                    _jacobian = jacobian;
                    _jState = jState;
                    _jIncrement = jIncrement;
                    _extended = extended;
                    _xState = xState;
                    _xIncrement = xIncrement;
                    return;
                }
                catch (InvalidOperationException)
                {
                    // Reject affine exceptional samples during one-time setup.
                }
            }
        }
        throw new InvalidOperationException($"No benchmark-safe context found for {Bits} bits.");
    }

    [Benchmark(Baseline = true)] public WeierstrassPoint AffineWeierstrassFixedStep() => _weierstrass.Add(_wState, _wIncrement);
    [Benchmark] public JacobianWeierstrassPoint JacobianMixedFixedStep() => _jacobian.AddMixed(_jState, _jIncrement);
    [Benchmark] public EdwardsPoint AffineEdwardsFixedStep() => _edwards.Add(_eState, _eIncrement);
    [Benchmark] public ExtendedEdwardsPoint ExtendedEdwardsMixedFixedStep() => _extended.AddMixed(_xState, _xIncrement);
    [Benchmark] public WeierstrassPoint AffineWeierstrassDouble() => _weierstrass.DoublePoint(_wState);
    [Benchmark] public JacobianWeierstrassPoint JacobianDouble() => _jacobian.DoublePoint(_jState);
    [Benchmark] public EdwardsPoint AffineEdwardsDouble() => _edwards.Add(_eState, _eState);
    [Benchmark] public ExtendedEdwardsPoint ExtendedEdwardsDouble() => _extended.DoublePoint(_xState);
    [Benchmark] public WeierstrassPoint AffineWeierstrassScalar() => _weierstrass.Multiply(_wState, Scalar);
    [Benchmark] public JacobianWeierstrassPoint JacobianScalar() => _jacobian.Multiply(_jState, Scalar);
    [Benchmark] public EdwardsPoint AffineEdwardsScalar() => _edwards.Multiply(_eState, Scalar);
    [Benchmark] public ExtendedEdwardsPoint ExtendedEdwardsScalar() => _extended.Multiply(_xState, Scalar);
}
