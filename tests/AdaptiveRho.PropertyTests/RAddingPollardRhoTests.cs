using System.Numerics;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;
using AdaptiveRho.Solvers;
using AdaptiveRho.Walks;

namespace AdaptiveRho.PropertyTests;

public sealed class RAddingPollardRhoTests
{
    private static readonly ContextId Context = new("rho-test-context");
    private static readonly CurveId CurveId = new("rho-test-curve");
    private static readonly SubgroupId SubgroupId = new("rho-test-subgroup");

    [Theory]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(32)]
    [InlineData(64)]
    public void FloydSolverSupportsEveryDeclaredR(int r)
    {
        var (subgroup, target) = CreateOrder19Context(7);
        var configuration = CreateConfiguration(subgroup, target, 7, r, WalkArithmeticMode.AffineWeierstrass, new(), 1000UL + (ulong)r);
        var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
        Assert.Equal(RhoSolveStatus.Solved, result.Status);
        Assert.Equal(new BigInteger(7), result.DiscreteLog);
        Assert.True(result.Metrics.InformativeCollisions > 0);
        Assert.StartsWith("sha256:", result.ReplaySignature);
        if (r == 8) Assert.Equal("sha256:b40f02233a9490a2bb34bfbd37000e85825bb9a7dd570c1259cb2fe28d4b9af4", result.ReplaySignature);
    }

    [Fact]
    public void RandomizedSmallCasesSolveAndReplayExactly()
    {
        for (var secret = 1; secret < 19; secret++)
        {
            var (subgroup, target) = CreateOrder19Context(secret);
            var configuration = CreateConfiguration(subgroup, target, secret, 16,
                WalkArithmeticMode.JacobianWeierstrass, new(AssertInvariant: true), (ulong)(9000 + secret));
            var first = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
            var second = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
            Assert.Equal(RhoSolveStatus.Solved, first.Status);
            Assert.Equal(new BigInteger(secret), first.DiscreteLog);
            Assert.Equal(first.ReplaySignature, second.ReplaySignature);
            Assert.Equal(first.Metrics with { ElapsedSeconds = 0 }, second.Metrics with { ElapsedSeconds = 0 });
        }
    }

    [Fact]
    public void VerifiedOrder107KnownTargetsSolve()
    {
        foreach (var secret in new[] { 1, 7, 53, 106 })
        {
            var curve = new ShortWeierstrassCurve(new PrimeModulus(101), 3, 17, new FullCurveOrder(107));
            var subgroup = new PrimeSubgroup(curve, curve.Point(0, 44), new SubgroupOrder(107));
            var target = curve.Multiply(subgroup.Generator, secret);
            var configuration = CreateConfiguration(subgroup, target, secret, 32,
                WalkArithmeticMode.JacobianWeierstrass, new(), (ulong)(20_000 + secret), WalkPartition.Sha256PointModR);
            var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
            Assert.True(result.Status == RhoSolveStatus.Solved,
                $"secret={secret}, restarts={result.Metrics.Restarts}, uninformative={result.Metrics.UninformativeCollisions}");
            Assert.Equal(new BigInteger(secret), result.DiscreteLog);
        }
    }

    [Fact]
    public void FixedTableOrder107SuccessRatesRemainVisible()
    {
        var xSuccesses = 0;
        var hashSuccesses = 0;
        for (var secret = 1; secret < 107; secret++)
        {
            var curve = new ShortWeierstrassCurve(new PrimeModulus(101), 3, 17, new FullCurveOrder(107));
            var subgroup = new PrimeSubgroup(curve, curve.Point(0, 44), new SubgroupOrder(107));
            var target = curve.Multiply(subgroup.Generator, secret);
            foreach (var partition in new[] { WalkPartition.XModR, WalkPartition.Sha256PointModR })
            {
                var configuration = CreateConfiguration(subgroup, target, secret, 32,
                    WalkArithmeticMode.JacobianWeierstrass, new(), (ulong)(30_000 + secret), partition);
                var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
                if (result.Status == RhoSolveStatus.Solved)
                {
                    Assert.Equal(new BigInteger(secret), result.DiscreteLog);
                    if (partition == WalkPartition.XModR) xSuccesses++; else hashSuccesses++;
                }
            }
        }
        Assert.Equal(105, xSuccesses);
        Assert.Equal(105, hashSuccesses);
    }

    [Fact]
    public void ReferenceAllVisitedSolverIsACorrectnessOracle()
    {
        var (subgroup, target) = CreateOrder19Context(11);
        var configuration = CreateConfiguration(subgroup, target, 11, 8, WalkArithmeticMode.AffineWeierstrass, new(), 42);
        var result = new AllVisitedReferenceSolver(new(subgroup, target, configuration)).Solve();
        Assert.Equal(RhoSolveStatus.Solved, result.Status);
        Assert.Equal(new BigInteger(11), result.DiscreteLog);
    }

    [Fact]
    public void FeatureFlagsAreIndependentAndComposable()
    {
        var variants = new[]
        {
            new WalkFeatureFlags(AssertInvariant: true),
            new WalkFeatureFlags(NegationCanonicalization: true),
            new WalkFeatureFlags(NonBacktracking: true),
            new WalkFeatureFlags(AssertInvariant: true, NegationCanonicalization: true, NonBacktracking: true),
        };
        foreach (var flags in variants)
        {
            var (subgroup, target) = CreateOrder19Context(9);
            var configuration = CreateConfiguration(subgroup, target, 9, 16, WalkArithmeticMode.JacobianWeierstrass, flags, 7171);
            var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
            Assert.Equal(RhoSolveStatus.Solved, result.Status);
            Assert.Equal(new BigInteger(9), result.DiscreteLog);
        }
    }

    [Fact]
    public void ExtendedEdwardsModePreservesTheLogicalWalk()
    {
        var modulus = new PrimeModulus(17);
        var curve = new ShortWeierstrassCurve(modulus, 6, 10, new FullCurveOrder(20));
        var subgroup = new PrimeSubgroup(curve, curve.Point(10, 4), new SubgroupOrder(5));
        var target = curve.Multiply(subgroup.Generator, 3);
        var metadata = new ConversionContextMetadata(Context, CurveId, SubgroupId);
        var conversion = Assert.IsType<DirectCurveModelConversion>(CurveModelConverter.Analyze(curve, metadata, [BigInteger.One], 0).Conversion);
        var affine = CreateConfiguration(subgroup, target, 3, 8, WalkArithmeticMode.AffineWeierstrass, new(), 5150);
        var extended = CreateConfiguration(subgroup, target, 3, 8, WalkArithmeticMode.ExtendedEdwards, new(), 5150);
        var affineState = new RAddingWalkKernel(subgroup, target, affine).CreateState(2, 1);
        var extendedKernel = new RAddingWalkKernel(subgroup, target, extended, conversion);
        var extendedState = extendedKernel.CreateState(2, 1);
        for (var index = 0; index < 20; index++)
        {
            affineState = new RAddingWalkKernel(subgroup, target, affine).Advance(affineState);
            extendedState = extendedKernel.Advance(extendedState);
            Assert.Equal(affineState.Point, extendedState.Point);
            Assert.Equal(affineState.A, extendedState.A);
            Assert.Equal(affineState.B, extendedState.B);
        }
    }

    [Fact]
    public void CollisionResolutionRejectsUninformativeAndVerifiesSolutions()
    {
        var (subgroup, target) = CreateOrder19Context(7);
        var same = new WalkState(target, 7, 0, null);
        Assert.False(CollisionResolver.TryResolve(subgroup, target, same, same, out _));
        var other = new WalkState(target, 0, 1, null);
        Assert.True(CollisionResolver.TryResolve(subgroup, target, same, other, out var recovered));
        Assert.Equal(new BigInteger(7), recovered);
    }

    [Fact]
    public void ValidatorsRejectBadIncrementInversePairsAndShortRelations()
    {
        var (subgroup, target) = CreateOrder19Context(7);
        var good = CreateConfiguration(subgroup, target, 7, 8, WalkArithmeticMode.AffineWeierstrass, new(), 1);
        var entries = good.Increments.ToArray();
        entries[1] = new WalkIncrement(-entries[0].Alpha, -entries[0].Beta, subgroup.Curve.Negate(entries[0].Point));
        var inverseConfig = WalkConfiguration.Create(new("inverse-pairs"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 1, entries, null,
            new(RejectInversePairs: true), new(64, 1));
        Assert.Throws<ArgumentException>(() => new RAddingWalkKernel(subgroup, target, inverseConfig));

        var repeated = Enumerable.Range(0, 8).Select(_ => new WalkIncrement(1, 0, subgroup.Generator)).ToArray();
        var shortRelation = WalkConfiguration.Create(new("short-cycle"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 1, repeated, null,
            new(ShortCycleBound: 4), new(64, 1));
        _ = new RAddingWalkKernel(subgroup, target, shortRelation);

        var relationEntries = repeated.ToArray();
        relationEntries[0] = new(1, 0, subgroup.Curve.Multiply(subgroup.Generator, 1));
        relationEntries[1] = new(2, 0, subgroup.Curve.Multiply(subgroup.Generator, 2));
        relationEntries[2] = new(-3, 0, subgroup.Curve.Multiply(subgroup.Generator, -3));
        var rejectedRelation = WalkConfiguration.Create(new("rejected-cycle"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 1, relationEntries, null,
            new(ShortCycleBound: 3), new(64, 1));
        Assert.Throws<ArgumentException>(() => new RAddingWalkKernel(subgroup, target, rejectedRelation));

        var bad = entries.ToArray();
        bad[0] = bad[0] with { Alpha = bad[0].Alpha + 1 };
        var badConfig = WalkConfiguration.Create(new("bad-equation"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 1, bad, null, new(), new(64, 1));
        Assert.Throws<ArgumentException>(() => new RAddingWalkKernel(subgroup, target, badConfig));
    }

    [Fact]
    public void RetryPolicyBoundsUninformativeWalksAndMetricsSerialize()
    {
        var (subgroup, target) = CreateOrder19Context(7);
        var repeated = Enumerable.Range(0, 8).Select(_ => new WalkIncrement(1, 0, subgroup.Generator)).ToArray();
        var configuration = WalkConfiguration.Create(new("uninformative"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 123, repeated, null, new(), new(64, 2));
        var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
        Assert.Equal(RhoSolveStatus.RetryLimitReached, result.Status);
        Assert.Equal(2, result.Metrics.Restarts);
        Assert.True(result.Metrics.UninformativeCollisions > 0);
        var json = RhoMetricsDocument.Create(new("experiment-step05"), new("walk-step05"), configuration, result).ToJson();
        using var document = System.Text.Json.JsonDocument.Parse(json);
        Assert.Equal("retry_limit_reached", document.RootElement.GetProperty("solve_status").GetString());
        Assert.Equal(configuration.ConfigurationHash.Value, document.RootElement.GetProperty("configuration_hash").GetString());
        Assert.Equal("123", document.RootElement.GetProperty("seed").GetString());
    }

    [Fact]
    public void ConfigurationHashIncludesIterationChangingFlagsAndMapping()
    {
        var (subgroup, target) = CreateOrder19Context(7);
        var first = CreateConfiguration(subgroup, target, 7, 8, WalkArithmeticMode.AffineWeierstrass, new(), 99);
        var second = CreateConfiguration(subgroup, target, 7, 8, WalkArithmeticMode.AffineWeierstrass,
            new(NegationCanonicalization: true), 99);
        var remapped = WalkConfiguration.Create(new("rho-candidate"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 99, first.Increments,
            first.TagMapping.Reverse(), new(), new(256, 8));
        Assert.NotEqual(first.ConfigurationHash, second.ConfigurationHash);
        Assert.NotEqual(first.ConfigurationHash, remapped.ConfigurationHash);
        Assert.Throws<ArgumentOutOfRangeException>(() => WalkConfiguration.Create(new("bad-r"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 1, first.Increments.Take(7), null, new(), new(1, 0)));

        var samePayloadDifferentCandidate = WalkConfiguration.Create(new("transport-id"), Context, CurveId, SubgroupId,
            WalkPartition.XModR, WalkArithmeticMode.AffineWeierstrass, 99, first.Increments,
            first.TagMapping, new(), new(256, 8));
        Assert.Equal(first.ConfigurationHash, samePayloadDifferentCandidate.ConfigurationHash);

        var serialized = WalkConfigurationJson.Serialize(first);
        var loaded = WalkConfigurationJson.Load(serialized, subgroup.Curve);
        Assert.Equal(first.ConfigurationHash, loaded.ConfigurationHash);
        Assert.Equal(first.R, loaded.R);
        Assert.Throws<InvalidDataException>(() => WalkConfigurationJson.Load(
            serialized.Replace(first.ConfigurationHash.Value, "sha256:" + new string('0', 64), StringComparison.Ordinal), subgroup.Curve));
        Assert.Throws<InvalidDataException>(() => WalkConfigurationJson.Load(
            serialized.Replace("\"candidate_id\"", "\"unexpected\": 1, \"candidate_id\"", StringComparison.Ordinal), subgroup.Curve));
    }

    [Fact]
    public void VersionOneSchemaExampleLoadsWithItsDeclaredHash()
    {
        var (subgroup, _) = CreateOrder19Context(7);
        var path = Path.Combine(FindRepositoryRoot(), "schemas", "examples", "v1", "walk-configuration.example.json");
        var loaded = WalkConfigurationJson.Load(File.ReadAllText(path), subgroup.Curve);
        Assert.Equal(8, loaded.R);
        Assert.Equal("sha256:16628b42a763c89b45677eb46b4443754ee20f39286f855e5cb132d16bedd926",
            loaded.ConfigurationHash.Value);
    }

    [Fact]
    public void AcceptedReplayFixtureMatchesLogicalResult()
    {
        var path = Path.Combine(FindRepositoryRoot(), "tests", "fixtures", "step05", "r-adding-replay-v1.json");
        using var fixture = System.Text.Json.JsonDocument.Parse(File.ReadAllText(path));
        var expected = fixture.RootElement;
        var secret = int.Parse(expected.GetProperty("discrete_log").GetString()!, System.Globalization.CultureInfo.InvariantCulture);
        var (subgroup, target) = CreateOrder19Context(secret);
        var configuration = CreateConfiguration(subgroup, target, secret, expected.GetProperty("r").GetInt32(),
            WalkArithmeticMode.AffineWeierstrass, new(), ulong.Parse(expected.GetProperty("seed").GetString()!, System.Globalization.CultureInfo.InvariantCulture));
        var result = new RAddingPollardRhoSolver(new(subgroup, target, configuration)).Solve();
        Assert.Equal(expected.GetProperty("configuration_hash").GetString(), configuration.ConfigurationHash.Value);
        Assert.Equal(expected.GetProperty("replay_signature").GetString(), result.ReplaySignature);
        Assert.Equal(expected.GetProperty("steps").GetInt64(), result.Metrics.Steps);
        Assert.Equal(expected.GetProperty("restarts").GetInt32(), result.Metrics.Restarts);
        Assert.Equal(expected.GetProperty("informative_collisions").GetInt32(), result.Metrics.InformativeCollisions);
        Assert.Equal(expected.GetProperty("uninformative_collisions").GetInt32(), result.Metrics.UninformativeCollisions);
    }

    private static (PrimeSubgroup Subgroup, WeierstrassPoint Target) CreateOrder19Context(int secret)
    {
        var curve = new ShortWeierstrassCurve(new PrimeModulus(17), 2, 2, new FullCurveOrder(19));
        var subgroup = new PrimeSubgroup(curve, curve.Point(5, 1), new SubgroupOrder(19));
        return (subgroup, curve.Multiply(subgroup.Generator, secret));
    }

    private static WalkConfiguration CreateConfiguration(
        PrimeSubgroup subgroup, WeierstrassPoint target, int secret, int r,
        WalkArithmeticMode arithmetic, WalkFeatureFlags flags, ulong seed)
        => CreateConfiguration(subgroup, target, secret, r, arithmetic, flags, seed, WalkPartition.XModR);

    private static WalkConfiguration CreateConfiguration(
        PrimeSubgroup subgroup, WeierstrassPoint target, int secret, int r,
        WalkArithmeticMode arithmetic, WalkFeatureFlags flags, ulong seed, WalkPartition partition)
    {
        var n = subgroup.Order.Value;
        var entries = new List<WalkIncrement>();
        for (var index = 0; index < r; index++)
        {
            var beta = (3 * index + 1) % n;
            var alpha = (index * index + 2) % n;
            while ((alpha + secret * beta) % n == 0) alpha = (alpha + 1) % n;
            var point = subgroup.Curve.Add(subgroup.Curve.Multiply(subgroup.Generator, alpha), subgroup.Curve.Multiply(target, beta));
            entries.Add(new(alpha, beta, point));
        }
        var mapping = Enumerable.Range(0, r).Select(index => (5 * index + 3) % r).ToArray();
        return WalkConfiguration.Create(new("rho-candidate"), Context, CurveId, SubgroupId,
            partition, arithmetic, seed, entries, mapping, flags, new(256, 8));
    }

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
