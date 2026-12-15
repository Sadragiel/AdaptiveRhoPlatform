using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Jacobian coordinates X:Y:Z with x=X/Z^2 and y=Y/Z^3.</summary>
public sealed class JacobianWeierstrassArithmetic
{
    public JacobianWeierstrassArithmetic(ShortWeierstrassCurve curve, FieldOperationCounter? counter = null)
    {
        ArgumentNullException.ThrowIfNull(curve);
        Curve = curve;
        Counter = counter;
        Identity = new JacobianWeierstrassPoint(
            this,
            new FieldElement(0, curve.Modulus),
            new FieldElement(1, curve.Modulus),
            new FieldElement(0, curve.Modulus));
    }

    public ShortWeierstrassCurve Curve { get; }
    public FieldOperationCounter? Counter { get; }
    public JacobianWeierstrassPoint Identity { get; }

    public JacobianWeierstrassPoint FromAffine(WeierstrassPoint point)
    {
        if (!Curve.Contains(point)) throw new ArgumentException("Point belongs to another curve.", nameof(point));
        if (point.IsIdentity) return Identity;
        Counter?.RecordMemoryLoad(2);
        return new(this, point.X, point.Y, new FieldElement(1, Curve.Modulus));
    }

    public JacobianWeierstrassPoint Negate(JacobianWeierstrassPoint point)
    {
        EnsureOwned(point);
        return point.IsIdentity ? point : new(this, point.X, -point.Y, point.Z);
    }

    public WeierstrassPoint ToAffine(JacobianWeierstrassPoint point)
    {
        EnsureOwned(point);
        if (point.IsIdentity) return Curve.Identity;
        Counter?.RecordMemoryLoad(3);
        var zInverse = Inverse(point.Z);
        var zInverseSquared = Square(zInverse);
        var zInverseCubed = Multiply(zInverseSquared, zInverse);
        return Curve.Point(
            Multiply(point.X, zInverseSquared).Value,
            Multiply(point.Y, zInverseCubed).Value);
    }

    public JacobianAffineIncrement Precompute(WeierstrassPoint increment)
    {
        if (!Curve.Contains(increment) || increment.IsIdentity)
            throw new ArgumentException("A fixed affine increment must be a non-identity point on the curve.", nameof(increment));
        Counter?.RecordMemoryLoad(2);
        return new JacobianAffineIncrement(this, increment.X, increment.Y);
    }

    public JacobianWeierstrassPoint Add(
        JacobianWeierstrassPoint left,
        JacobianWeierstrassPoint right)
    {
        EnsureOwned(left);
        EnsureOwned(right);
        if (left.IsIdentity) return right;
        if (right.IsIdentity) return left;
        Counter?.RecordMemoryLoad(6);

        var z1Squared = Square(left.Z);
        var z2Squared = Square(right.Z);
        var u1 = Multiply(left.X, z2Squared);
        var u2 = Multiply(right.X, z1Squared);
        var s1 = Multiply(left.Y, Multiply(right.Z, z2Squared));
        var s2 = Multiply(right.Y, Multiply(left.Z, z1Squared));
        if (u1 == u2) return s1 == s2 ? DoublePoint(left) : Identity;

        var h = Subtract(u2, u1);
        var twoH = Add(h, h);
        var i = Square(twoH);
        var j = Multiply(h, i);
        var sDifference = Subtract(s2, s1);
        var r = Add(sDifference, sDifference);
        var v = Multiply(u1, i);
        var x = Subtract(Subtract(Square(r), j), Add(v, v));
        var s1TimesJ = Multiply(s1, j);
        var y = Subtract(Multiply(r, Subtract(v, x)), Add(s1TimesJ, s1TimesJ));
        var z = Multiply(
            Subtract(Subtract(Square(Add(left.Z, right.Z)), z1Squared), z2Squared),
            h);
        return new(this, x, y, z);
    }

    public JacobianWeierstrassPoint AddMixed(
        JacobianWeierstrassPoint state,
        JacobianAffineIncrement increment)
    {
        EnsureOwned(state);
        if (!ReferenceEquals(this, increment.Owner))
            throw new ArgumentException("Increment belongs to another arithmetic context.", nameof(increment));
        if (state.IsIdentity) return new(this, increment.X, increment.Y, new FieldElement(1, Curve.Modulus));
        Counter?.RecordMemoryLoad(5);

        var zSquared = Square(state.Z);
        var u2 = Multiply(increment.X, zSquared);
        var s2 = Multiply(increment.Y, Multiply(state.Z, zSquared));
        if (state.X == u2) return state.Y == s2 ? DoublePoint(state) : Identity;

        var h = Subtract(u2, state.X);
        var hSquared = Square(h);
        var twoHSquared = Add(hSquared, hSquared);
        var i = Add(twoHSquared, twoHSquared);
        var j = Multiply(h, i);
        var rDifference = Subtract(s2, state.Y);
        var r = Add(rDifference, rDifference);
        var v = Multiply(state.X, i);
        var x = Subtract(Subtract(Square(r), j), Add(v, v));
        var yTimesJ = Multiply(state.Y, j);
        var y = Subtract(Multiply(r, Subtract(v, x)), Add(yTimesJ, yTimesJ));
        var z = Subtract(Subtract(Square(Add(state.Z, h)), zSquared), hSquared);
        return new(this, x, y, z);
    }

    public JacobianWeierstrassPoint DoublePoint(JacobianWeierstrassPoint point)
    {
        EnsureOwned(point);
        if (point.IsIdentity || point.Y.IsZero) return Identity;
        Counter?.RecordMemoryLoad(3);
        var a = Square(point.X);
        var b = Square(point.Y);
        var c = Square(b);
        var xPlusB = Add(point.X, b);
        var dBase = Subtract(Subtract(Square(xPlusB), a), c);
        var d = Add(dBase, dBase);
        var zSquared = Square(point.Z);
        var zFourth = Square(zSquared);
        var threeA = Add(Add(a, a), a);
        var e = Add(threeA, Multiply(Curve.A, zFourth));
        var f = Square(e);
        var x = Subtract(f, Add(d, d));
        var eightC = c;
        for (var index = 0; index < 3; index++) eightC = Add(eightC, eightC);
        var y = Subtract(Multiply(e, Subtract(d, x)), eightC);
        var yTimesZ = Multiply(point.Y, point.Z);
        var z = Add(yTimesZ, yTimesZ);
        return new(this, x, y, z);
    }

    public JacobianWeierstrassPoint Multiply(JacobianWeierstrassPoint point, BigInteger scalar)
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
    private void EnsureOwned(JacobianWeierstrassPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        if (!ReferenceEquals(this, point.Owner)) throw new ArgumentException("Point belongs to another arithmetic context.", nameof(point));
    }
}

public sealed class JacobianWeierstrassPoint
{
    internal JacobianWeierstrassPoint(
        JacobianWeierstrassArithmetic owner,
        FieldElement x,
        FieldElement y,
        FieldElement z) => (Owner, X, Y, Z) = (owner, x, y, z);
    internal JacobianWeierstrassArithmetic Owner { get; }
    public FieldElement X { get; }
    public FieldElement Y { get; }
    public FieldElement Z { get; }
    public bool IsIdentity => Z.IsZero;
}

public sealed record JacobianAffineIncrement
{
    internal JacobianAffineIncrement(JacobianWeierstrassArithmetic owner, FieldElement x, FieldElement y) =>
        (Owner, X, Y) = (owner, x, y);
    internal JacobianWeierstrassArithmetic Owner { get; }
    public FieldElement X { get; }
    public FieldElement Y { get; }
}
