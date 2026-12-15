using System.Numerics;
using System.Text;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class SageCurveConversionParityTests
{
    private static readonly string Root = FindRepositoryRoot();
    private static readonly ConversionContextMetadata Metadata = new(
        new ContextId("sage-conversion"),
        new CurveId("sage-curve"),
        new SubgroupId("sage-subgroup"));

    [Fact]
    public void ParametersPointsTargetsAndIncrementsMatchSageMath()
    {
        using var fixture = LoadFixture();
        foreach (var item in fixture.RootElement.GetProperty("cases").EnumerateArray())
        {
            var conversion = BuildConversion(item);
            Assert.Equal(Parse(item, "montgomery_a"), conversion.Montgomery.A.Value);
            Assert.Equal(Parse(item, "montgomery_b"), conversion.Montgomery.B.Value);
            Assert.Equal(Parse(item, "edwards_a"), conversion.Edwards.A.Value);
            Assert.Equal(Parse(item, "edwards_d"), conversion.Edwards.D.Value);
            Assert.Equal(Metadata, conversion.Metadata);

            var generator = ParseWeierstrassPoint(conversion.Weierstrass, item.GetProperty("generator"));
            var target = ParseWeierstrassPoint(conversion.Weierstrass, item.GetProperty("target"));
            AssertMaps(item.GetProperty("generator_maps"), conversion, generator);
            AssertMaps(item.GetProperty("target_maps"), conversion, target);

            var targetScalar = Parse(item, "target_scalar");
            Assert.Equal(target, conversion.Weierstrass.Multiply(generator, targetScalar));
            var mappedTarget = RequireMapped(conversion.ToEdwards(target));
            var mappedGenerator = RequireMapped(conversion.ToEdwards(generator));
            Assert.Equal(mappedTarget, conversion.Edwards.Multiply(mappedGenerator, targetScalar));

            var increments = item.GetProperty("increments").EnumerateArray().ToArray();
            var sourceIncrements = increments
                .Select(value => ParseWeierstrassPoint(conversion.Weierstrass, value.GetProperty("weierstrass")))
                .ToArray();
            var mappedIncrements = conversion.MapIncrements(sourceIncrements);
            Assert.Equal(increments.Length, mappedIncrements.Count);
            for (var index = 0; index < increments.Length; index++)
            {
                AssertEdwardsPoint(increments[index].GetProperty("edwards"), RequireMapped(mappedIncrements[index]));
            }

            AssertMaps(
                item.GetProperty("two_torsion"),
                conversion,
                ParseWeierstrassPoint(conversion.Weierstrass, item.GetProperty("two_torsion").GetProperty("weierstrass")));
        }
    }

    [Fact]
    public void HomomorphismScalarAndRoundTripPropertiesMatchSageMath()
    {
        using var fixture = LoadFixture();
        foreach (var item in fixture.RootElement.GetProperty("cases").EnumerateArray())
        {
            var conversion = BuildConversion(item);
            var generator = ParseWeierstrassPoint(conversion.Weierstrass, item.GetProperty("generator"));
            var target = ParseWeierstrassPoint(conversion.Weierstrass, item.GetProperty("target"));
            var mappedGenerator = RequireMapped(conversion.ToEdwards(generator));
            var mappedTarget = RequireMapped(conversion.ToEdwards(target));
            var mappedSum = RequireMapped(conversion.ToEdwards(conversion.Weierstrass.Add(generator, target)));
            Assert.Equal(mappedSum, conversion.Edwards.Add(mappedGenerator, mappedTarget));
            AssertEdwardsPoint(item.GetProperty("sum_maps").GetProperty("edwards"), mappedSum);
            Assert.Equal(
                conversion.ToMontgomery(conversion.Weierstrass.Add(generator, target)),
                conversion.Montgomery.Add(
                    conversion.ToMontgomery(generator),
                    conversion.ToMontgomery(target)));

            foreach (var scalarCase in item.GetProperty("scalar_maps").EnumerateArray())
            {
                var scalar = Parse(scalarCase, "scalar");
                var sourceMultiple = conversion.Weierstrass.Multiply(generator, scalar);
                var mappedMultiple = RequireMapped(conversion.ToEdwards(sourceMultiple));
                Assert.Equal(mappedMultiple, conversion.Edwards.Multiply(mappedGenerator, scalar));
                AssertEdwardsPoint(scalarCase.GetProperty("edwards"), mappedMultiple);

                var backToMontgomery = RequireMapped(conversion.ToMontgomery(mappedMultiple));
                Assert.Equal(sourceMultiple, conversion.ToWeierstrass(backToMontgomery));
            }

            var order = Parse(item, "generator_order");
            var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes(
                $"step03-scalars-{conversion.Weierstrass.Modulus.Value}"));
            for (var sample = 0; sample < 128; sample++)
            {
                var scalar = random.NextBigInteger(2 * order) - order;
                var sourceMultiple = conversion.Weierstrass.Multiply(generator, scalar);
                var mappedMultiple = RequireMapped(conversion.ToEdwards(sourceMultiple));
                Assert.Equal(mappedMultiple, conversion.Edwards.Multiply(mappedGenerator, scalar));
                Assert.Equal(
                    conversion.ToMontgomery(sourceMultiple),
                    conversion.Montgomery.Multiply(conversion.ToMontgomery(generator), scalar));
            }
        }
    }

    [Fact]
    public void SageCoverageAccountingIsCompleteAndIncludesFallbacks()
    {
        using var fixture = LoadFixture();
        var direct = 0;
        var isogeny = 0;
        var unsupported = 0;
        foreach (var item in fixture.RootElement.GetProperty("coverage").EnumerateArray())
        {
            var itemDirect = item.GetProperty("direct_birational").GetInt32();
            var itemIsogeny = item.GetProperty("isogeny_required").GetInt32();
            var itemUnsupported = item.GetProperty("unsupported_for_experiment").GetInt32();
            Assert.Equal(
                item.GetProperty("nonsingular").GetInt32(),
                itemDirect + itemIsogeny + itemUnsupported);
            direct += itemDirect;
            isogeny += itemIsogeny;
            unsupported += itemUnsupported;
        }
        Assert.True(direct > 0);
        Assert.True(isogeny > 0);
        Assert.True(unsupported > 0);
    }

    private static DirectCurveModelConversion BuildConversion(JsonElement item)
    {
        var curve = new ShortWeierstrassCurve(
            new PrimeModulus(Parse(item, "modulus")),
            Parse(item, "weierstrass_a"),
            Parse(item, "weierstrass_b"),
            new FullCurveOrder(Parse(item, "full_order")));
        var assessment = CurveModelConverter.Analyze(curve, Metadata, [Parse(item, "alpha")], 0);
        Assert.Equal(CurveConversionState.DirectBirational, assessment.State);
        var conversion = Assert.IsType<DirectCurveModelConversion>(assessment.Conversion);
        Assert.Equal(Parse(item, "scale"), conversion.Scale.Value);
        return conversion;
    }

    private static void AssertMaps(
        JsonElement expected,
        DirectCurveModelConversion conversion,
        WeierstrassPoint source)
    {
        var montgomery = conversion.ToMontgomery(source);
        AssertMontgomeryPoint(expected.GetProperty("montgomery"), montgomery);
        var edwards = RequireMapped(conversion.ToEdwards(montgomery));
        AssertEdwardsPoint(expected.GetProperty("edwards"), edwards);
        Assert.Equal(source, conversion.ToWeierstrass(montgomery));
    }

    private static T RequireMapped<T>(PointMapResult<T> result) where T : class
    {
        Assert.Equal(PointMapState.Mapped, result.State);
        return Assert.IsType<T>(result.Point);
    }

    private static void AssertMontgomeryPoint(JsonElement expected, MontgomeryPoint actual)
    {
        if (expected.ValueKind == JsonValueKind.Null)
        {
            Assert.True(actual.IsIdentity);
            return;
        }
        Assert.False(actual.IsIdentity);
        Assert.Equal(Parse(expected, "u"), actual.U.Value);
        Assert.Equal(Parse(expected, "v"), actual.V.Value);
    }

    private static void AssertEdwardsPoint(JsonElement expected, EdwardsPoint actual)
    {
        Assert.Equal(Parse(expected, "x"), actual.X.Value);
        Assert.Equal(Parse(expected, "y"), actual.Y.Value);
    }

    private static WeierstrassPoint ParseWeierstrassPoint(ShortWeierstrassCurve curve, JsonElement value) =>
        value.ValueKind == JsonValueKind.Null
            ? curve.Identity
            : curve.Point(Parse(value, "x"), Parse(value, "y"));

    private static JsonDocument LoadFixture() => JsonDocument.Parse(File.ReadAllText(
        Path.Combine(Root, "tests", "fixtures", "step03", "sage-curve-conversions-v1.json")));

    private static BigInteger Parse(JsonElement element, string name) => BigInteger.Parse(
        element.GetProperty(name).GetString()!,
        System.Globalization.CultureInfo.InvariantCulture);

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "AdaptiveRhoPlatform.sln"))) return directory.FullName;
            directory = directory.Parent;
        }
        throw new DirectoryNotFoundException("Could not locate AdaptiveRhoPlatform.sln.");
    }
}
