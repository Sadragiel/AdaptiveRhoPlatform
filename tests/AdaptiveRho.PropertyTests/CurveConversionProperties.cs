using System.Numerics;
using System.Text;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class CurveConversionProperties
{
    private static readonly ConversionContextMetadata Metadata = new(
        new ContextId("conversion-context"),
        new CurveId("conversion-curve"),
        new SubgroupId("conversion-subgroup"));

    [Fact]
    public void GeneratedContextsAreDirectAndMetadataStable()
    {
        foreach (var prime in new BigInteger[] { 17, 29, 101, 65537 })
        {
            var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes($"step03-generator-{prime}"));
            for (var sample = 0; sample < 16; sample++)
            {
                var conversion = DirectConvertibleContextGenerator.Generate(
                    new PrimeModulus(prime), Metadata, random);
                Assert.Equal(Metadata, conversion.Metadata);
                var assessment = CurveModelConverter.Analyze(
                    conversion.Weierstrass,
                    Metadata,
                    [conversion.Alpha.Value],
                    0);
                Assert.Equal(CurveConversionState.DirectBirational, assessment.State);
                Assert.NotNull(assessment.Conversion);
            }
        }
    }

    [Fact]
    public void ExceptionalAffinePointsAndFallbackAreExplicit()
    {
        var field = new PrimeModulus(17);
        var curve = new ShortWeierstrassCurve(field, 15, 1);
        var conversion = AssertDirect(CurveModelConverter.Analyze(curve, Metadata, [1], 0));

        var exceptionalWeierstrass = curve.Point(0, 1);
        var exceptional = conversion.ToEdwards(exceptionalWeierstrass);
        Assert.Equal(PointMapState.Exceptional, exceptional.State);
        Assert.Null(exceptional.Point);
        Assert.NotEmpty(exceptional.Reason);

        var twoTorsion = curve.Point(1, 0);
        var mappedTwoTorsion = RequireMapped(conversion.ToEdwards(twoTorsion));
        Assert.Equal(BigInteger.Zero, mappedTwoTorsion.X.Value);
        Assert.Equal(new BigInteger(16), mappedTwoTorsion.Y.Value);
        Assert.Equal(twoTorsion, conversion.ToWeierstrass(
            RequireMapped(conversion.ToMontgomery(mappedTwoTorsion))));

        var largeWithoutHint = new ShortWeierstrassCurve(new PrimeModulus(65537), 2, 3);
        var fallback = CurveModelConverter.Analyze(largeWithoutHint, Metadata, exhaustiveRootLimit: 100);
        Assert.Equal(CurveConversionState.UnsupportedForExperiment, fallback.State);
        Assert.Null(fallback.Conversion);

        Assert.Throws<ArgumentException>(() =>
            CurveModelConverter.Analyze(curve, Metadata, [2], 0));
        Assert.True(Enum.IsDefined(CurveConversionState.QuadraticTwistRequired));
        Assert.True(Enum.IsDefined(CurveConversionState.IsogenyRequired));
    }

    [Fact]
    public void ExhaustiveSmallCurveSurveyUsesDirectOrHonestFallbackStates()
    {
        var counts = Enum.GetValues<CurveConversionState>().ToDictionary(state => state, _ => 0);
        foreach (var prime in new[] { 5, 7, 11, 13, 17, 19 })
        {
            var modulus = new PrimeModulus(prime);
            for (var a = 0; a < prime; a++)
            {
                for (var b = 0; b < prime; b++)
                {
                    ShortWeierstrassCurve curve;
                    try
                    {
                        curve = new ShortWeierstrassCurve(modulus, a, b);
                    }
                    catch (ArgumentException)
                    {
                        continue;
                    }

                    var fullOrder = CountPoints(curve);
                    curve = new ShortWeierstrassCurve(modulus, a, b, new FullCurveOrder(fullOrder));
                    var assessment = CurveModelConverter.Analyze(curve, Metadata);
                    counts[assessment.State]++;
                    Assert.Equal(
                        assessment.State == CurveConversionState.DirectBirational,
                        assessment.Conversion is not null);
                }
            }
        }

        Assert.True(counts[CurveConversionState.DirectBirational] > 0);
        Assert.True(counts[CurveConversionState.IsogenyRequired] > 0);
        Assert.True(counts[CurveConversionState.UnsupportedForExperiment] > 0);
    }

    private static DirectCurveModelConversion AssertDirect(CurveConversionAssessment assessment)
    {
        Assert.Equal(CurveConversionState.DirectBirational, assessment.State);
        return Assert.IsType<DirectCurveModelConversion>(assessment.Conversion);
    }

    private static T RequireMapped<T>(PointMapResult<T> result) where T : class
    {
        Assert.Equal(PointMapState.Mapped, result.State);
        return Assert.IsType<T>(result.Point);
    }

    private static BigInteger CountPoints(ShortWeierstrassCurve curve)
    {
        var count = BigInteger.One;
        for (var x = BigInteger.Zero; x < curve.Modulus.Value; x++)
        {
            for (var y = BigInteger.Zero; y < curve.Modulus.Value; y++)
            {
                if (curve.ContainsCoordinates(
                    new FieldElement(x, curve.Modulus),
                    new FieldElement(y, curve.Modulus)))
                {
                    count++;
                }
            }
        }
        return count;
    }
}
