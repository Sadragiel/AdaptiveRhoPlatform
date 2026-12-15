using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Extended coordinates X:Y:Z:T with x=X/Z, y=Y/Z, and XY=ZT.</summary>
public sealed class ExtendedEdwardsArithmetic
{
    public ExtendedEdwardsArithmetic(TwistedEdwardsCurve curve, FieldOperationCounter? counter = null)
    {
        ArgumentNullException.ThrowIfNull(curve);
        Curve = curve;
        Counter = counter;
        Identity = new ExtendedEdwardsPoint(
            this,
            new FieldElement(0, curve.Modulus),
            new FieldElement(1, curve.Modulus),
            new FieldElement(1, curve.Modulus),
            new FieldElement(0, curve.Modulus));
    }

    public TwistedEdwardsCurve Curve { get; }
    public FieldOperationCounter? Counter { get; }
    public ExtendedEdwardsPoint Identity { get; }

    public ExtendedEdwardsPoint FromAffine(EdwardsPoint point)
    {
        if (!ReferenceEquals(point.Curve, Curve)) throw new ArgumentException("Point belongs to another curve.", nameof(point));
        Counter?.RecordMemoryLoad(2);
        return new(this, point.X, point.Y, new FieldElement(1, Curve.Modulus), Multiply(point.X, point.Y));
    }

    public EdwardsPoint ToAffine(ExtendedEdwardsPoint point)
    {
        EnsureOwned(point);
        if (point.IsIdentity) return Curve.Identity;
        Counter?.RecordMemoryLoad(3);
        var inverse = Inverse(point.Z);
        return Curve.Point(Multiply(point.X, inverse).Value, Multiply(point.Y, inverse).Value);
    }

    public ExtendedEdwardsPoint Negate(ExtendedEdwardsPoint point)
    {
        EnsureOwned(point);
        return new(this, -point.X, point.Y, point.Z, -point.T);
    }

    /// <summary>Canonical W coordinates for the existing tag/DP contract, using
    /// one inversion. The native extended point remains the iteration state.</summary>
    public WeierstrassPoint ToWeierstrass(ExtendedEdwardsPoint point, DirectCurveModelConversion conversion)
    {
        EnsureOwned(point);
        ArgumentNullException.ThrowIfNull(conversion);
        if (!ReferenceEquals(conversion.Edwards, Curve)) throw new ArgumentException("Wrong conversion.", nameof(conversion));
        if (point.Z.IsZero) throw new InvalidOperationException("Invalid extended projective boundary.");
        if (point.IsIdentity) return conversion.Weierstrass.Identity;
        if (point.X.IsZero && point.Y == -point.Z)
            return conversion.Weierstrass.Point(conversion.Alpha.Value, 0);
        // u=(Z+Y)/(Z-Y), v=Z*(Z+Y)/(X*(Z-Y)); W=(u/s+alpha,v/s).
        var plus = Add(point.Z, point.Y);
        var denominator = Multiply(conversion.Scale, Multiply(point.X, Subtract(point.Z, point.Y)));
        if (denominator.IsZero) throw new InvalidOperationException("Exceptional Edwards-to-Weierstrass point.");
        var inv = Inverse(denominator);
        return conversion.Weierstrass.Point(
            Add(Multiply(Multiply(point.X, plus), inv), conversion.Alpha).Value,
            Multiply(Multiply(point.Z, plus), inv).Value);
    }

    public EdwardsAffineIncrement Precompute(EdwardsPoint increment)
    {
        if (!ReferenceEquals(increment.Curve, Curve) || increment.IsIdentity)
            throw new ArgumentException("A fixed affine increment must be a non-identity point on the curve.", nameof(increment));
        Counter?.RecordMemoryLoad(2);
        var xPlusY = Add(increment.X, increment.Y);
        var dTimesT = Multiply(Curve.D, Multiply(increment.X, increment.Y));
        var aTimesX = Multiply(Curve.A, increment.X);
        return new(this, increment.X, increment.Y, xPlusY, dTimesT, aTimesX);
    }

    public ExtendedEdwardsPoint Add(ExtendedEdwardsPoint left, ExtendedEdwardsPoint right)
    {
        EnsureOwned(left);
        EnsureOwned(right);
        Counter?.RecordMemoryLoad(8);
        var a = Multiply(left.X, right.X);
        var b = Multiply(left.Y, right.Y);
        var c = Multiply(Curve.D, Multiply(left.T, right.T));
        var d = Multiply(left.Z, right.Z);
        var e = Subtract(Subtract(Multiply(Add(left.X, left.Y), Add(right.X, right.Y)), a), b);
        var f = Subtract(d, c);
        var g = Add(d, c);
        var h = Subtract(b, Multiply(Curve.A, a));
        return new(this, Multiply(e, f), Multiply(g, h), Multiply(f, g), Multiply(e, h));
    }

    public ExtendedEdwardsPoint AddMixed(ExtendedEdwardsPoint state, EdwardsAffineIncrement increment)
    {
        EnsureOwned(state);
        if (!ReferenceEquals(this, increment.Owner))
            throw new ArgumentException("Increment belongs to another arithmetic context.", nameof(increment));
        Counter?.RecordMemoryLoad(9);
        var a = Multiply(state.X, increment.X);
        var b = Multiply(state.Y, increment.Y);
        var c = Multiply(state.T, increment.DTimesT);
        var d = state.Z;
        var e = Subtract(Subtract(Multiply(Add(state.X, state.Y), increment.XPlusY), a), b);
        var f = Subtract(d, c);
        var g = Add(d, c);
        var h = Subtract(b, Multiply(state.X, increment.ATimesX));
        return new(this, Multiply(e, f), Multiply(g, h), Multiply(f, g), Multiply(e, h));
    }

    public ExtendedEdwardsPoint DoublePoint(ExtendedEdwardsPoint point)
    {
        EnsureOwned(point);
        Counter?.RecordMemoryLoad(4);
        var a = Square(point.X);
        var b = Square(point.Y);
        var zSquared = Square(point.Z);
        var c = Add(zSquared, zSquared);
        var d = Multiply(Curve.A, a);
        var e = Subtract(Subtract(Square(Add(point.X, point.Y)), a), b);
        var g = Add(d, b);
        var f = Subtract(g, c);
        var h = Subtract(d, b);
        return new(this, Multiply(e, f), Multiply(g, h), Multiply(f, g), Multiply(e, h));
    }

    public ExtendedEdwardsPoint Multiply(ExtendedEdwardsPoint point, BigInteger scalar)
    {
        EnsureOwned(point);
        if (scalar.Sign < 0) return Multiply(FromAffine(Curve.Negate(ToAffine(point))), BigInteger.Negate(scalar));
        var result = Identity;
        var addend = point;
        while (scalar > 0)
        {
            if (!scalar.IsEven) result = Add(result, addend);
            addend = DoublePoint(addend);
            scalar >>= 1;
        }
        return result;
    }

    private FieldElement Add(FieldElement x, FieldElement y) => CountedFieldOperations.Add(x, y, Counter);
    private FieldElement Subtract(FieldElement x, FieldElement y) => CountedFieldOperations.Subtract(x, y, Counter);
    private FieldElement Multiply(FieldElement x, FieldElement y) => CountedFieldOperations.Multiply(x, y, Counter);
    private FieldElement Square(FieldElement x) => CountedFieldOperations.Square(x, Counter);
    private FieldElement Inverse(FieldElement x) => CountedFieldOperations.Inverse(x, Counter);
    private void EnsureOwned(ExtendedEdwardsPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        if (!ReferenceEquals(this, point.Owner)) throw new ArgumentException("Point belongs to another arithmetic context.", nameof(point));
    }
}

public sealed class ExtendedEdwardsPoint
{
    internal ExtendedEdwardsPoint(
        ExtendedEdwardsArithmetic owner,
        FieldElement x,
        FieldElement y,
        FieldElement z,
        FieldElement t) => (Owner, X, Y, Z, T) = (owner, x, y, z, t);
    internal ExtendedEdwardsArithmetic Owner { get; }
    public FieldElement X { get; }
    public FieldElement Y { get; }
    public FieldElement Z { get; }
    public FieldElement T { get; }
    public bool IsIdentity => X.IsZero && Y == Z;
}

public sealed record EdwardsAffineIncrement
{
    internal EdwardsAffineIncrement(
        ExtendedEdwardsArithmetic owner,
        FieldElement x,
        FieldElement y,
        FieldElement xPlusY,
        FieldElement dTimesT,
        FieldElement aTimesX) =>
        (Owner, X, Y, XPlusY, DTimesT, ATimesX) = (owner, x, y, xPlusY, dTimesT, aTimesX);
    internal ExtendedEdwardsArithmetic Owner { get; }
    public FieldElement X { get; }
    public FieldElement Y { get; }
    public FieldElement XPlusY { get; }
    public FieldElement DTimesT { get; }
    public FieldElement ATimesX { get; }
}
