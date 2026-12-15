using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class OptimizedArithmeticParityTests
{
    private static readonly string Root = FindRepositoryRoot();
    private static readonly ConversionContextMetadata Metadata = new(
        new ContextId("optimized-parity"),
        new CurveId("optimized-curve"),
        new SubgroupId("optimized-subgroup"));

    [Fact]
    public void JacobianAndExtendedEdwardsMatchAffineAndSageFixtures()
    {
        using var fixture = LoadFixture();
        foreach (var item in fixture.RootElement.GetProperty("cases").EnumerateArray())
        {
            var conversion = BuildConversion(item);
            var weierstrass = conversion.Weierstrass;
            var generator = ParsePoint(weierstrass, item.GetProperty("generator"));
            var target = ParsePoint(weierstrass, item.GetProperty("target"));
            var jacobian = new JacobianWeierstrassArithmetic(weierstrass);
            var generatorJ = jacobian.FromAffine(generator);
            var targetJ = jacobian.FromAffine(target);
            var targetPrecomputed = jacobian.Precompute(target);

            Assert.Equal(weierstrass.Add(generator, target), jacobian.ToAffine(jacobian.Add(generatorJ, targetJ)));
            Assert.Equal(weierstrass.Add(generator, target), jacobian.ToAffine(jacobian.AddMixed(generatorJ, targetPrecomputed)));
            Assert.Equal(weierstrass.DoublePoint(generator), jacobian.ToAffine(jacobian.DoublePoint(generatorJ)));

            var generatorE = RequireMapped(conversion.ToEdwards(generator));
            var targetE = RequireMapped(conversion.ToEdwards(target));
            var extended = new ExtendedEdwardsArithmetic(conversion.Edwards);
            var generatorX = extended.FromAffine(generatorE);
            var targetX = extended.FromAffine(targetE);
            var targetEPrecomputed = extended.Precompute(targetE);
            Assert.Equal(conversion.Edwards.Add(generatorE, targetE), extended.ToAffine(extended.Add(generatorX, targetX)));
            Assert.Equal(conversion.Edwards.Add(generatorE, targetE), extended.ToAffine(extended.AddMixed(generatorX, targetEPrecomputed)));
            Assert.Equal(conversion.Edwards.Add(generatorE, generatorE), extended.ToAffine(extended.DoublePoint(generatorX)));

            var order = Parse(item, "generator_order");
            for (var scalar = -2 * order; scalar <= 2 * order; scalar++)
            {
                Assert.Equal(
                    weierstrass.Multiply(generator, scalar),
                    jacobian.ToAffine(jacobian.Multiply(generatorJ, scalar)));
                Assert.Equal(
                    conversion.Edwards.Multiply(generatorE, scalar),
                    extended.ToAffine(extended.Multiply(generatorX, scalar)));
                Assert.Equal(weierstrass.Multiply(generator, scalar),
                    extended.ToWeierstrass(extended.Multiply(generatorX, scalar), conversion));
                Assert.Equal(weierstrass.Multiply(generator, -scalar),
                    extended.ToWeierstrass(extended.Negate(extended.Multiply(generatorX, scalar)), conversion));
            }
        }
    }

    [Fact]
    public void ConversionsCountOneInverseAndMixedEdwardsSavesMultiplications()
    {
        using var fixture = LoadFixture();
        var item = fixture.RootElement.GetProperty("cases")[0];
        var conversion = BuildConversion(item);
        var generator = ParsePoint(conversion.Weierstrass, item.GetProperty("generator"));
        var target = ParsePoint(conversion.Weierstrass, item.GetProperty("target"));

        var jacobianCounter = new FieldOperationCounter();
        var jacobian = new JacobianWeierstrassArithmetic(conversion.Weierstrass, jacobianCounter);
        var generatorJ = jacobian.FromAffine(generator);
        jacobianCounter.Reset();
        _ = jacobian.ToAffine(generatorJ);
        Assert.Equal(1, jacobianCounter.Inversions);

        var generatorE = RequireMapped(conversion.ToEdwards(generator));
        var targetE = RequireMapped(conversion.ToEdwards(target));
        var generalCounter = new FieldOperationCounter();
        var general = new ExtendedEdwardsArithmetic(conversion.Edwards, generalCounter);
        var generalGenerator = general.FromAffine(generatorE);
        var generalTarget = general.FromAffine(targetE);
        generalCounter.Reset();
        _ = general.Add(generalGenerator, generalTarget);
        var generalCounts = generalCounter.Snapshot();

        var mixedCounter = new FieldOperationCounter();
        var mixed = new ExtendedEdwardsArithmetic(conversion.Edwards, mixedCounter);
        var mixedGenerator = mixed.FromAffine(generatorE);
        var precomputed = mixed.Precompute(targetE);
        mixedCounter.Reset();
        _ = mixed.AddMixed(mixedGenerator, precomputed);
        var mixedCounts = mixedCounter.Snapshot();

        Assert.Equal(0, generalCounts.Inversions);
        Assert.Equal(0, mixedCounts.Inversions);
        Assert.True(mixedCounts.Multiplications < generalCounts.Multiplications);
        Assert.True(mixedCounts.MemoryLoads > 0);
        Assert.Equal(9, mixedCounts.Multiplications);

        mixedCounter.Reset();
        _ = mixed.ToAffine(mixedGenerator);
        Assert.Equal(1, mixedCounter.Inversions);
        mixedCounter.Reset();
        Assert.Equal(generator, mixed.ToWeierstrass(mixedGenerator, conversion));
        Assert.Equal(1, mixedCounter.Inversions);
    }

    [Fact]
    public void PrecomputedIncrementsCannotCrossArithmeticContexts()
    {
        using var fixture = LoadFixture();
        var item = fixture.RootElement.GetProperty("cases")[0];
        var conversion = BuildConversion(item);
        var generator = ParsePoint(conversion.Weierstrass, item.GetProperty("generator"));
        var first = new JacobianWeierstrassArithmetic(conversion.Weierstrass);
        var second = new JacobianWeierstrassArithmetic(conversion.Weierstrass);
        var increment = first.Precompute(generator);
        Assert.Throws<ArgumentException>(() => second.AddMixed(second.FromAffine(generator), increment));
    }

    [Fact]
    public void ProjectiveFormulaOperationCountsRemainExplicit()
    {
        using var fixture = LoadFixture();
        var item = fixture.RootElement.GetProperty("cases")[0];
        var conversion = BuildConversion(item);
        var generator = ParsePoint(conversion.Weierstrass, item.GetProperty("generator"));
        var target = ParsePoint(conversion.Weierstrass, item.GetProperty("target"));

        var jacobianCounter = new FieldOperationCounter();
        var jacobian = new JacobianWeierstrassArithmetic(conversion.Weierstrass, jacobianCounter);
        var generatorJ = jacobian.FromAffine(generator);
        var targetJ = jacobian.Precompute(target);
        jacobianCounter.Reset();
        _ = jacobian.AddMixed(generatorJ, targetJ);
        Assert.Equal(new FieldOperationCounts(7, 4, 14, 0, 5), jacobianCounter.Snapshot());

        jacobianCounter.Reset();
        _ = jacobian.DoublePoint(generatorJ);
        Assert.Equal(new FieldOperationCounts(3, 7, 15, 0, 3), jacobianCounter.Snapshot());

        var generatorE = RequireMapped(conversion.ToEdwards(generator));
        var targetE = RequireMapped(conversion.ToEdwards(target));
        var edwardsCounter = new FieldOperationCounter();
        var edwards = new ExtendedEdwardsArithmetic(conversion.Edwards, edwardsCounter);
        var generatorX = edwards.FromAffine(generatorE);
        var targetX = edwards.Precompute(targetE);
        edwardsCounter.Reset();
        _ = edwards.AddMixed(generatorX, targetX);
        Assert.Equal(new FieldOperationCounts(9, 0, 6, 0, 9), edwardsCounter.Snapshot());

        edwardsCounter.Reset();
        _ = edwards.DoublePoint(generatorX);
        Assert.Equal(new FieldOperationCounts(5, 4, 7, 0, 4), edwardsCounter.Snapshot());
    }

    private static DirectCurveModelConversion BuildConversion(JsonElement item)
    {
        var curve = new ShortWeierstrassCurve(
            new PrimeModulus(Parse(item, "modulus")),
            Parse(item, "weierstrass_a"),
            Parse(item, "weierstrass_b"),
            new FullCurveOrder(Parse(item, "full_order")));
        var assessment = CurveModelConverter.Analyze(curve, Metadata, [Parse(item, "alpha")], 0);
        return Assert.IsType<DirectCurveModelConversion>(assessment.Conversion);
    }

    [Theory]
    [InlineData("2147483647")]
    [InlineData("2305843009213693951")]
    [InlineData("170141183460469231731687303715884105727")]
    [InlineData("57896044618658097711785492504343953926634992332820282019728792003956564819949")]
    public void DirectProjectiveReadbackMatchesAffineThrough255Bits(string prime)
    {
        var modulus = new PrimeModulus(BigInteger.Parse(prime, System.Globalization.CultureInfo.InvariantCulture));
        var random = new Sha256CounterRandomSource(System.Text.Encoding.UTF8.GetBytes("pre-pilot-arithmetic-" + prime));
        var conversion = DirectConvertibleContextGenerator.Generate(modulus, Metadata, random);
        WeierstrassPoint? point = null;
        for (var x = 0; x < 4096; x++)
        {
            var fieldX = new FieldElement(x, modulus);
            if (!(fieldX.Pow(3) + conversion.Weierstrass.A * fieldX + conversion.Weierstrass.B).TrySquareRoot(out var y)) continue;
            var candidate = conversion.Weierstrass.Point(x, y.Value);
            if (conversion.ToEdwards(candidate).Point is not null && !conversion.Weierstrass.DoublePoint(candidate).IsIdentity)
            { point = candidate; break; }
        }
        Assert.NotNull(point);
        var extended = new ExtendedEdwardsArithmetic(conversion.Edwards);
        var native = extended.FromAffine(RequireMapped(conversion.ToEdwards(point!)));
        var increment = extended.Precompute(RequireMapped(conversion.ToEdwards(point!)));
        var expected = point!;
        for (var i = 0; i < 32; i++)
        {
            native = extended.AddMixed(native, increment);
            expected = conversion.Weierstrass.Add(expected, point!);
            Assert.Equal(expected, extended.ToWeierstrass(native, conversion));
        }
    }

    private static T RequireMapped<T>(PointMapResult<T> result) where T : class => Assert.IsType<T>(result.Point);
    private static WeierstrassPoint ParsePoint(ShortWeierstrassCurve curve, JsonElement value) =>
        value.ValueKind == JsonValueKind.Null ? curve.Identity : curve.Point(Parse(value, "x"), Parse(value, "y"));
    private static BigInteger Parse(JsonElement element, string name) => BigInteger.Parse(
        element.GetProperty(name).GetString()!, System.Globalization.CultureInfo.InvariantCulture);
    private static JsonDocument LoadFixture() => JsonDocument.Parse(File.ReadAllText(
        Path.Combine(Root, "tests", "fixtures", "step03", "sage-curve-conversions-v1.json")));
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
