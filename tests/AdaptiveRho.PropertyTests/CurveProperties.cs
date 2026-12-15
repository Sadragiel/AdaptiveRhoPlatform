using System.Numerics;
using System.Text;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class CurveProperties
{
    public static TheoryData<long, long, long> Curves => new()
    {
        { 5, 1, 0 },
        { 17, 2, 2 },
        { 101, 2, 3 },
    };

    [Theory]
    [MemberData(nameof(Curves))]
    public void GroupLawsHoldAcrossDeterministicSamples(long prime, long a, long b)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(prime), a, b);
        var points = EnumerateAffinePoints(curve);
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes($"curve-laws-{prime}-{a}-{b}"));

        for (var sample = 0; sample < 128; sample++)
        {
            var p = points[(int)random.NextBigInteger(points.Count)];
            var q = points[(int)random.NextBigInteger(points.Count)];
            var r = points[(int)random.NextBigInteger(points.Count)];
            var sum = curve.Add(p, q);

            Assert.True(curve.Contains(sum));
            Assert.Equal(p, curve.Add(p, curve.Identity));
            Assert.Equal(p, curve.Add(curve.Identity, p));
            Assert.True(curve.Add(p, curve.Negate(p)).IsIdentity);
            Assert.Equal(curve.Add(p, q), curve.Add(q, p));
            Assert.Equal(curve.Add(curve.Add(p, q), r), curve.Add(p, curve.Add(q, r)));

            var m = random.NextBigInteger(20);
            var n = random.NextBigInteger(20);
            Assert.Equal(
                curve.Multiply(p, m + n),
                curve.Add(curve.Multiply(p, m), curve.Multiply(p, n)));
        }
    }

    [Fact]
    public void DoublingPointWithZeroYReturnsIdentity()
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(5), 1, 0);
        Assert.True(curve.DoublePoint(curve.Point(0, 0)).IsIdentity);
    }

    [Fact]
    public void CurveAndSubgroupClaimsAreStrictlyValidated()
    {
        Assert.Throws<ArgumentException>(() =>
            new ShortWeierstrassCurve(new PrimeModulus(17), 0, 0));

        var curve = new ShortWeierstrassCurve(
            new PrimeModulus(17),
            2,
            2,
            new FullCurveOrder(19));
        Assert.Throws<ArgumentException>(() => curve.Point(1, 1));

        var otherCurve = new ShortWeierstrassCurve(new PrimeModulus(17), 1, 3);
        Assert.Throws<ArgumentException>(() => curve.Add(curve.Point(5, 1), otherCurve.Point(2, 8)));

        var generator = curve.Point(5, 1);
        var subgroup = new PrimeSubgroup(curve, generator, new SubgroupOrder(19));
        Assert.True(subgroup.Contains(generator));
        Assert.True(subgroup.Contains(curve.Multiply(generator, 7)));
        Assert.Throws<ArgumentException>(() =>
            new PrimeSubgroup(curve, generator, new SubgroupOrder(17)));
        Assert.Throws<ArgumentException>(() =>
            new PrimeSubgroup(curve, generator, new SubgroupOrder(38)));

        var ambiguousCurve = new ShortWeierstrassCurve(
            new PrimeModulus(5),
            1,
            0,
            new FullCurveOrder(4));
        Assert.Throws<ArgumentException>(() =>
            new PrimeSubgroup(ambiguousCurve, ambiguousCurve.Point(0, 0), new SubgroupOrder(2)));

        var orderUnknownCurve = new ShortWeierstrassCurve(new PrimeModulus(17), 2, 2);
        Assert.Throws<ArgumentException>(() =>
            new PrimeSubgroup(orderUnknownCurve, orderUnknownCurve.Point(5, 1), new SubgroupOrder(19)));
    }

    private static List<WeierstrassPoint> EnumerateAffinePoints(ShortWeierstrassCurve curve)
    {
        var result = new List<WeierstrassPoint>();
        for (var x = BigInteger.Zero; x < curve.Modulus.Value; x++)
        {
            for (var y = BigInteger.Zero; y < curve.Modulus.Value; y++)
            {
                var fieldX = new FieldElement(x, curve.Modulus);
                var fieldY = new FieldElement(y, curve.Modulus);
                if (curve.ContainsCoordinates(fieldX, fieldY))
                {
                    result.Add(curve.Point(x, y));
                }
            }
        }

        Assert.NotEmpty(result);
        return result;
    }
}
