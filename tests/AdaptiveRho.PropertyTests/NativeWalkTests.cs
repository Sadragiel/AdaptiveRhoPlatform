using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Solvers;
using AdaptiveRho.Walks;
using AdaptiveRho.Experiments;

namespace AdaptiveRho.PropertyTests;

public sealed class NativeWalkTests
{
    [Theory]
    [InlineData(WalkArithmeticMode.NativeEdwardsV2)]
    [InlineData(WalkArithmeticMode.NativeJacobianV2)]
    public void PilotPolicyPinsActualConversionWithoutRewritingWalkHashes(WalkArithmeticMode mode)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var kernel = new RAddingWalkKernel(group, curve.Multiply(group.Generator, 23),
            Config(group, mode, new WalkFeatureFlags(), WalkPartition.XModR));
        var map = kernel.NativeConversion;
        var document = new Dictionary<string, object?> { ["schema_version"] = "pilot-policy.2",
            ["configuration_hash"] = kernel.Configuration.ConfigurationHash.Value, ["conversion_sha256"] = map?.Sha256,
            ["conversion"] = map is null ? null : new Dictionary<string, string> {
                ["version"] = map.Version, ["modulus"] = map.Modulus, ["weierstrass_a"] = map.WeierstrassA,
                ["weierstrass_b"] = map.WeierstrassB, ["alpha"] = map.Alpha, ["scale"] = map.Scale,
                ["edwards_a"] = map.EdwardsA, ["edwards_d"] = map.EdwardsD, ["sha256"] = map.Sha256 } };
        void Check() => PilotPolicyBinding.Validate(JsonSerializer.SerializeToElement(document), kernel);
        Check();
        if (map is not null)
        {
            ((Dictionary<string, string>)document["conversion"]!)["scale"] = "0";
            Assert.Throws<InvalidDataException>(Check);
            ((Dictionary<string, string>)document["conversion"]!)["scale"] = map.Scale;
        }
        document["conversion_sha256"] = "sha256:" + new string('0', 64);
        Assert.Throws<InvalidDataException>(Check);
        document["conversion_sha256"] = map?.Sha256;
        document["schema_version"] = "pilot-policy.1";
        Assert.Throws<InvalidDataException>(Check);
    }
    [Theory]
    [InlineData(WalkArithmeticMode.NativeJacobianV2, false)]
    [InlineData(WalkArithmeticMode.NativeJacobianV2, true)]
    [InlineData(WalkArithmeticMode.NativeEdwardsV2, false)]
    [InlineData(WalkArithmeticMode.NativeEdwardsV2, true)]
    public void NativeStateMatchesReferenceAcrossFlagsTagsAndRestarts(WalkArithmeticMode mode, bool shaTag)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var target = curve.Multiply(group.Generator, 23);
        foreach (var negate in new[] { false, true })
        foreach (var nonbacktracking in new[] { false, true })
        {
            var flags = new WalkFeatureFlags(NegationCanonicalization: negate, NonBacktracking: nonbacktracking);
            var partition = shaTag ? WalkPartition.Sha256PointModR : WalkPartition.XModR;
            var config = Config(group, mode, flags, partition);
            var reference = new RAddingWalkKernel(group, target, Config(group, WalkArithmeticMode.AffineWeierstrass, flags, partition));
            var native = new RAddingWalkKernel(group, target, config);
            if (mode == WalkArithmeticMode.NativeEdwardsV2)
            {
                Assert.NotNull(native.NativeConversion);
                Assert.Equal(native.NativeConversion, new RAddingWalkKernel(group, target, config).NativeConversion);
                Assert.Equal("433", native.NativeConversion.Modulus);
                Assert.StartsWith("sha256:", native.NativeConversion.Sha256);
            }
            else Assert.Null(native.NativeConversion);
            var a = reference.CreateState(2, 1);
            var b = native.CreateState(2, 1);
            for (var i = 0; i < 150; i++)
            {
                a = reference.Advance(a); b = native.Advance(b);
                Assert.Equal(a.Point, b.Point); Assert.Equal(a.A, b.A); Assert.Equal(a.B, b.B);
                Assert.Equal(a.LastIncrementIndex, b.LastIncrementIndex);
                native.AssertInvariant(b);
                if (i == 74) b = new WalkState(b.Point, b.A, b.B, b.LastIncrementIndex);
            }
            Assert.Equal(150, native.NativeMetrics!.Steps);
            Assert.Equal(2, native.NativeMetrics.BoundaryValidations);
            var loaded = WalkConfigurationJson.Load(WalkConfigurationJson.Serialize(config), curve);
            Assert.Equal(config.ConfigurationHash, loaded.ConfigurationHash);
            Assert.Equal("2.0.0", loaded.SchemaVersion);
            Assert.Throws<InvalidDataException>(() => WalkConfigurationJson.Load(
                WalkConfigurationJson.Serialize(config).Replace("2.0.0", "1.0.0", StringComparison.Ordinal), curve));
        }
    }

    [Fact]
    public void CopiedRecordCannotForgeTrustedCoefficientsOrPoint()
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var kernel = new RAddingWalkKernel(group, curve.Multiply(group.Generator, 23), Config(group, WalkArithmeticMode.NativeJacobianV2, new(), WalkPartition.XModR));
        var state = kernel.CreateState(2, 1);
        Assert.Throws<InvalidOperationException>(() => kernel.Advance(state with { A = 3 }));
        Assert.Throws<InvalidOperationException>(() => kernel.Advance(state with { Point = group.Generator }));
        Assert.Throws<ArgumentException>(() => kernel.Advance(state with { LastIncrementIndex = 99 }));
        Assert.Throws<ArgumentException>(() => kernel.Advance(state with { B = -1 }));
        var next = kernel.Advance(state);
        kernel.AssertInvariant(next);
        Assert.Equal(1, kernel.NativeMetrics!.Steps);
    }

    [Theory]
    [InlineData(WalkArithmeticMode.NativeJacobianV2)]
    [InlineData(WalkArithmeticMode.NativeEdwardsV2)]
    public void NativeFloydSolvesAndVerifiesKnownAnswer(WalkArithmeticMode mode)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var target = curve.Multiply(group.Generator, 23);
        var kernel = new RAddingWalkKernel(group, target, Config(group, mode, new(), WalkPartition.Sha256PointModR));
        var result = new RAddingPollardRhoSolver(kernel).Solve();
        Assert.Equal(RhoSolveStatus.Solved, result.Status);
        Assert.Equal(new BigInteger(23), result.DiscreteLog);
        Assert.Equal(target, curve.Multiply(group.Generator, result.DiscreteLog!.Value));
    }

    private static WalkConfiguration Config(PrimeSubgroup group, WalkArithmeticMode mode, WalkFeatureFlags flags, WalkPartition tag)
    {
        var increments = Enumerable.Range(1, 8).Select(i =>
        {
            var alpha = new BigInteger(i);
            var beta = new BigInteger(i * i % 59);
            return new WalkIncrement(alpha, beta, group.Curve.Multiply(group.Generator, alpha + 23 * beta));
        });
        return WalkConfiguration.Create(new("native-candidate"), new("native-context"), new("native-curve"), new("native-subgroup"),
            tag, mode, 7619, increments, null, flags, new(512, 12));
    }

    [Fact]
    public void NativeConfigurationHashMatchesIndependentPythonExporter()
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var config = Config(group, WalkArithmeticMode.NativeJacobianV2, new(), WalkPartition.Sha256PointModR);
        Assert.Equal("sha256:60eb2950e6de46b9d037ae9cad41e67471692ad65a55472e881e796d7fc3a122", config.ConfigurationHash.Value);
    }

    [Theory]
    [InlineData(WalkArithmeticMode.NativeJacobianV2)]
    [InlineData(WalkArithmeticMode.NativeEdwardsV2)]
    public void NativeTransitionsMatchIndependentPythonEvaluator(WalkArithmeticMode mode)
    {
        var root = new DirectoryInfo(AppContext.BaseDirectory);
        while (root is not null && !File.Exists(Path.Combine(root.FullName, "AdaptiveRhoPlatform.sln"))) root = root.Parent;
        using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(root!.FullName,
            "tests", "fixtures", "pre-pilot", "native-transition-v2.json")));
        var curve = new ShortWeierstrassCurve(new PrimeModulus(433), 86, 217, new FullCurveOrder(472));
        var group = new PrimeSubgroup(curve, curve.Point(180, 42), new SubgroupOrder(59));
        var kernel = new RAddingWalkKernel(group, curve.Multiply(group.Generator, 23),
            Config(group, mode, new(NegationCanonicalization: true, NonBacktracking: true), WalkPartition.Sha256PointModR));
        var state = kernel.CreateState(2, 1);
        foreach (var row in fixture.RootElement.GetProperty("rows").EnumerateArray())
        {
            state = kernel.Advance(state);
            var point = row.GetProperty("point");
            Assert.Equal(point.ValueKind == JsonValueKind.Null ? curve.Identity :
                curve.Point(BigInteger.Parse(point[0].GetString()!, System.Globalization.CultureInfo.InvariantCulture),
                    BigInteger.Parse(point[1].GetString()!, System.Globalization.CultureInfo.InvariantCulture)), state.Point);
            Assert.Equal(row.GetProperty("previous").GetInt32(), state.LastIncrementIndex);
            kernel.AssertInvariant(state);
        }
    }
}
