using System.Numerics;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

public enum CurveConversionState
{
    DirectBirational,
    QuadraticTwistRequired,
    IsogenyRequired,
    UnsupportedForExperiment,
}

public enum PointMapState
{
    Mapped,
    Exceptional,
}

public sealed record ConversionContextMetadata
{
    public ConversionContextMetadata(ContextId contextId, CurveId curveId, SubgroupId subgroupId)
    {
        if (contextId.Value is null || curveId.Value is null || subgroupId.Value is null)
        {
            throw new ArgumentException("Conversion metadata identifiers cannot be default values.");
        }
        ContextId = contextId;
        CurveId = curveId;
        SubgroupId = subgroupId;
    }

    public ContextId ContextId { get; }
    public CurveId CurveId { get; }
    public SubgroupId SubgroupId { get; }
}

public sealed record PointMapResult<T>(PointMapState State, T? Point, string Reason)
    where T : class;

public sealed record CurveConversionAssessment(
    CurveConversionState State,
    string Reason,
    DirectCurveModelConversion? Conversion);

public static class CurveModelConverter
{
    private const int DefaultExhaustiveRootLimit = 100_000;

    public static CurveConversionAssessment Analyze(
        ShortWeierstrassCurve curve,
        ConversionContextMetadata metadata,
        IEnumerable<BigInteger>? twoTorsionXHints = null,
        int exhaustiveRootLimit = DefaultExhaustiveRootLimit)
    {
        ArgumentNullException.ThrowIfNull(curve);
        ArgumentNullException.ThrowIfNull(metadata);
        ArgumentOutOfRangeException.ThrowIfNegative(exhaustiveRootLimit);
        if (curve.Modulus.Value == 3)
        {
            return Unsupported("Characteristic 3 is outside this conversion implementation.");
        }

        var roots = twoTorsionXHints is null
            ? FindRootsWhenFeasible(curve, exhaustiveRootLimit)
            : ValidateHints(curve, twoTorsionXHints);

        if (roots is null)
        {
            return Unsupported("A rational 2-torsion root hint is required above the exhaustive-search limit.");
        }

        foreach (var alpha in roots)
        {
            var three = new FieldElement(3, curve.Modulus);
            var c = three * alpha.Square() + curve.A;
            if (!c.IsZero && c.TrySquareRoot(out var squareRoot))
            {
                var scale = squareRoot.Inverse();
                var conversion = new DirectCurveModelConversion(curve, metadata, alpha, scale);
                return new CurveConversionAssessment(
                    CurveConversionState.DirectBirational,
                    "A rational 2-torsion root and nonzero square derivative produce a Montgomery model over the same field.",
                    conversion);
            }
        }

        if (curve.FullOrder is not { } fullOrder)
        {
            return Unsupported("No direct map was found and the curve order is unavailable for a safe fallback classification.");
        }

        if (fullOrder.Value % 4 == 0)
        {
            return new CurveConversionAssessment(
                CurveConversionState.IsogenyRequired,
                "The group order is divisible by four but no direct model was found; an explicit reviewed isogeny is required.",
                null);
        }

        return Unsupported("Neither a direct map nor an accepted same-context fallback is available.");

        static CurveConversionAssessment Unsupported(string reason) =>
            new(CurveConversionState.UnsupportedForExperiment, reason, null);
    }

    private static List<FieldElement>? FindRootsWhenFeasible(
        ShortWeierstrassCurve curve,
        int limit)
    {
        if (curve.Modulus.Value > limit) return null;
        var roots = new List<FieldElement>();
        for (var value = BigInteger.Zero; value < curve.Modulus.Value; value++)
        {
            var x = new FieldElement(value, curve.Modulus);
            if ((x.Pow(3) + curve.A * x + curve.B).IsZero) roots.Add(x);
        }
        return roots;
    }

    private static List<FieldElement> ValidateHints(
        ShortWeierstrassCurve curve,
        IEnumerable<BigInteger> hints)
    {
        var roots = new List<FieldElement>();
        foreach (var hint in hints.Distinct())
        {
            var x = new FieldElement(hint, curve.Modulus);
            if (!(x.Pow(3) + curve.A * x + curve.B).IsZero)
            {
                throw new ArgumentException("A supplied two-torsion x-coordinate is not a root.", nameof(hints));
            }
            roots.Add(x);
        }
        return roots;
    }
}

public sealed class DirectCurveModelConversion
{
    internal DirectCurveModelConversion(
        ShortWeierstrassCurve weierstrass,
        ConversionContextMetadata metadata,
        FieldElement alpha,
        FieldElement scale)
    {
        Weierstrass = weierstrass;
        Metadata = metadata;
        Alpha = alpha;
        Scale = scale;
        var three = new FieldElement(3, weierstrass.Modulus);
        var two = new FieldElement(2, weierstrass.Modulus);
        var montgomeryA = three * alpha * scale;
        var montgomeryB = scale;
        Montgomery = new MontgomeryCurve(weierstrass.Modulus, montgomeryA, montgomeryB);
        Edwards = new TwistedEdwardsCurve(
            weierstrass.Modulus,
            (montgomeryA + two) / montgomeryB,
            (montgomeryA - two) / montgomeryB);
    }

    public ConversionContextMetadata Metadata { get; }
    public ShortWeierstrassCurve Weierstrass { get; }
    public MontgomeryCurve Montgomery { get; }
    public TwistedEdwardsCurve Edwards { get; }
    public FieldElement Alpha { get; }
    public FieldElement Scale { get; }

    public MontgomeryPoint ToMontgomery(WeierstrassPoint point)
    {
        if (!Weierstrass.Contains(point))
        {
            throw new ArgumentException("Point does not belong to the source Weierstrass curve.", nameof(point));
        }
        return point.IsIdentity
            ? Montgomery.Identity
            : Montgomery.Point(
                (Scale * (point.X - Alpha)).Value,
                (Scale * point.Y).Value);
    }

    public WeierstrassPoint ToWeierstrass(MontgomeryPoint point)
    {
        if (!ReferenceEquals(point.Curve, Montgomery))
        {
            throw new ArgumentException("Point does not belong to the conversion's Montgomery curve.", nameof(point));
        }
        return point.IsIdentity
            ? Weierstrass.Identity
            : Weierstrass.Point(
                (point.U / Scale + Alpha).Value,
                (point.V / Scale).Value);
    }

    public PointMapResult<EdwardsPoint> ToEdwards(MontgomeryPoint point)
    {
        if (!ReferenceEquals(point.Curve, Montgomery))
        {
            throw new ArgumentException("Point does not belong to the conversion's Montgomery curve.", nameof(point));
        }
        if (point.IsIdentity) return new(PointMapState.Mapped, Edwards.Identity, string.Empty);
        var zero = new FieldElement(0, Weierstrass.Modulus);
        var one = new FieldElement(1, Weierstrass.Modulus);
        if (point.U == zero && point.V == zero)
        {
            return new(PointMapState.Mapped, Edwards.Point(0, -1), string.Empty);
        }
        if (point.V.IsZero)
        {
            return new(PointMapState.Exceptional, null, "The affine map x=u/v is undefined at nonzero 2-torsion.");
        }
        if ((point.U + one).IsZero)
        {
            return new(PointMapState.Exceptional, null, "The affine map y=(u-1)/(u+1) is undefined at u=-1.");
        }
        return new(PointMapState.Mapped, Edwards.Point(
            (point.U / point.V).Value,
            ((point.U - one) / (point.U + one)).Value), string.Empty);
    }

    public PointMapResult<MontgomeryPoint> ToMontgomery(EdwardsPoint point)
    {
        if (!ReferenceEquals(point.Curve, Edwards))
        {
            throw new ArgumentException("Point does not belong to the conversion's Edwards curve.", nameof(point));
        }
        if (point.IsIdentity) return new(PointMapState.Mapped, Montgomery.Identity, string.Empty);
        var zero = new FieldElement(0, Weierstrass.Modulus);
        var one = new FieldElement(1, Weierstrass.Modulus);
        if (point.X == zero && point.Y == -one)
        {
            return new(PointMapState.Mapped, Montgomery.Point(0, 0), string.Empty);
        }
        if ((one - point.Y).IsZero)
        {
            return new(PointMapState.Exceptional, null, "The affine inverse map u=(1+y)/(1-y) is undefined at y=1.");
        }
        if (point.X.IsZero)
        {
            return new(PointMapState.Exceptional, null, "The affine inverse map v=u/x is undefined at x=0.");
        }
        var u = (one + point.Y) / (one - point.Y);
        return new(PointMapState.Mapped, Montgomery.Point(u.Value, (u / point.X).Value), string.Empty);
    }

    public PointMapResult<EdwardsPoint> ToEdwards(WeierstrassPoint point) =>
        ToEdwards(ToMontgomery(point));

    public IReadOnlyList<PointMapResult<EdwardsPoint>> MapIncrements(
        IEnumerable<WeierstrassPoint> increments) =>
        increments.Select(ToEdwards).ToArray();
}
