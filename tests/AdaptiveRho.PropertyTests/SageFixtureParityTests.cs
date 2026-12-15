using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class SageFixtureParityTests
{
    private static readonly string Root = FindRepositoryRoot();

    [Fact]
    public void FieldOperationsMatchSageMath()
    {
        using var fixture = LoadFixture();
        foreach (var item in fixture.RootElement.GetProperty("field_cases").EnumerateArray())
        {
            var modulus = new PrimeModulus(Parse(item, "modulus"));
            var a = new FieldElement(Parse(item, "raw_a"), modulus);
            var b = new FieldElement(Parse(item, "raw_b"), modulus);

            Assert.Equal(Parse(item, "a"), a.Value);
            Assert.Equal(Parse(item, "b"), b.Value);
            Assert.Equal(Parse(item, "add"), (a + b).Value);
            Assert.Equal(Parse(item, "subtract"), (a - b).Value);
            Assert.Equal(Parse(item, "negate_a"), (-a).Value);
            Assert.Equal(Parse(item, "multiply"), (a * b).Value);
            Assert.Equal(Parse(item, "square_a"), a.Square().Value);
            Assert.Equal(Parse(item, "inverse_a"), a.Inverse().Value);
            Assert.Equal(Parse(item, "pow_a"), a.Pow(Parse(item, "exponent")).Value);
        }
    }

    [Fact]
    public void CurveOperationsAndPointOrdersMatchSageMath()
    {
        using var fixture = LoadFixture();
        foreach (var item in fixture.RootElement.GetProperty("curve_cases").EnumerateArray())
        {
            var curve = new ShortWeierstrassCurve(
                new PrimeModulus(Parse(item, "modulus")),
                Parse(item, "a"),
                Parse(item, "b"),
                new FullCurveOrder(Parse(item, "full_order")));
            var p = ParsePoint(curve, item.GetProperty("p"));
            var q = ParsePoint(curve, item.GetProperty("q"));

            AssertPoint(item.GetProperty("add"), curve.Add(p, q));
            AssertPoint(item.GetProperty("double_p"), curve.DoublePoint(p));
            AssertPoint(item.GetProperty("negate_p"), curve.Negate(p));

            var pointOrder = Parse(item, "p_order");
            Assert.True(curve.Multiply(p, pointOrder).IsIdentity);
            var fullOrder = Parse(item, "full_order");
            var hasUniquePrimeOrderSubgroup =
                PrimeModulus.IsPrime(pointOrder) &&
                fullOrder % pointOrder == 0 &&
                fullOrder / pointOrder % pointOrder != 0;
            if (hasUniquePrimeOrderSubgroup)
            {
                Assert.True(new PrimeSubgroup(curve, p, new SubgroupOrder(pointOrder)).Contains(p));
            }

            foreach (var scalarResult in item.GetProperty("scalar_results").EnumerateArray())
            {
                AssertPoint(
                    scalarResult.GetProperty("point"),
                    curve.Multiply(p, Parse(scalarResult, "scalar")));
            }
        }
    }

    private static JsonDocument LoadFixture()
    {
        var path = Path.Combine(Root, "tests", "fixtures", "step02", "sage-field-weierstrass-v1.json");
        return JsonDocument.Parse(File.ReadAllText(path));
    }

    private static BigInteger Parse(JsonElement element, string name) =>
        BigInteger.Parse(element.GetProperty(name).GetString()!, System.Globalization.CultureInfo.InvariantCulture);

    private static WeierstrassPoint ParsePoint(ShortWeierstrassCurve curve, JsonElement element) =>
        element.ValueKind == JsonValueKind.Null
            ? curve.Identity
            : curve.Point(Parse(element, "x"), Parse(element, "y"));

    private static void AssertPoint(JsonElement expected, WeierstrassPoint actual)
    {
        if (expected.ValueKind == JsonValueKind.Null)
        {
            Assert.True(actual.IsIdentity);
            return;
        }

        Assert.False(actual.IsIdentity);
        Assert.Equal(Parse(expected, "x"), actual.X.Value);
        Assert.Equal(Parse(expected, "y"), actual.Y.Value);
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "AdaptiveRhoPlatform.sln")))
            {
                return directory.FullName;
            }
            directory = directory.Parent;
        }
        throw new DirectoryNotFoundException("Could not locate AdaptiveRhoPlatform.sln.");
    }
}
