using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Affine short-Weierstrass curve y^2 = x^3 + ax + b over an odd prime field.</summary>
public sealed class ShortWeierstrassCurve
{
    public ShortWeierstrassCurve(
        PrimeModulus modulus,
        BigInteger a,
        BigInteger b,
        FullCurveOrder? fullOrder = null)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        Modulus = modulus;
        A = new FieldElement(a, modulus);
        B = new FieldElement(b, modulus);
        FullOrder = fullOrder;

        var four = new FieldElement(4, modulus);
        var twentySeven = new FieldElement(27, modulus);
        var discriminantCore = four * A.Pow(3) + twentySeven * B.Square();
        if (discriminantCore.IsZero)
        {
            throw new ArgumentException("The short-Weierstrass curve is singular.");
        }

        Identity = new WeierstrassPoint(this, isIdentity: true);
    }

    public PrimeModulus Modulus { get; }

    public FieldElement A { get; }

    public FieldElement B { get; }

    public FullCurveOrder? FullOrder { get; }

    public WeierstrassPoint Identity { get; }

    public WeierstrassPoint Point(BigInteger x, BigInteger y)
    {
        var fieldX = new FieldElement(x, Modulus);
        var fieldY = new FieldElement(y, Modulus);
        if (!ContainsCoordinates(fieldX, fieldY))
        {
            throw new ArgumentException("Coordinates do not lie on this curve.");
        }

        return new WeierstrassPoint(this, isIdentity: false, fieldX, fieldY);
    }

    public bool ContainsCoordinates(FieldElement x, FieldElement y)
    {
        if (!x.Modulus.Equals(Modulus) || !y.Modulus.Equals(Modulus))
        {
            return false;
        }

        return y.Square() == x.Pow(3) + A * x + B;
    }

    public bool Contains(WeierstrassPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        return ReferenceEquals(this, point.Curve) &&
            (point.IsIdentity || ContainsCoordinates(point.X, point.Y));
    }

    public WeierstrassPoint Negate(WeierstrassPoint point)
    {
        EnsureOwned(point);
        return point.IsIdentity ? Identity : new WeierstrassPoint(this, false, point.X, -point.Y);
    }

    public WeierstrassPoint Add(WeierstrassPoint left, WeierstrassPoint right)
    {
        EnsureOwned(left);
        EnsureOwned(right);

        if (left.IsIdentity)
        {
            return right;
        }

        if (right.IsIdentity)
        {
            return left;
        }

        if (left.X == right.X)
        {
            return left.Y + right.Y == new FieldElement(0, Modulus)
                ? Identity
                : DoublePoint(left);
        }

        var slope = (right.Y - left.Y) / (right.X - left.X);
        var x = slope.Square() - left.X - right.X;
        var y = slope * (left.X - x) - left.Y;
        return new WeierstrassPoint(this, false, x, y);
    }

    public WeierstrassPoint DoublePoint(WeierstrassPoint point)
    {
        EnsureOwned(point);
        if (point.IsIdentity || point.Y.IsZero)
        {
            return Identity;
        }

        var three = new FieldElement(3, Modulus);
        var two = new FieldElement(2, Modulus);
        var slope = (three * point.X.Square() + A) / (two * point.Y);
        var x = slope.Square() - two * point.X;
        var y = slope * (point.X - x) - point.Y;
        return new WeierstrassPoint(this, false, x, y);
    }

    public WeierstrassPoint Multiply(WeierstrassPoint point, BigInteger scalar)
    {
        EnsureOwned(point);
        if (scalar.Sign < 0)
        {
            return Multiply(Negate(point), BigInteger.Negate(scalar));
        }

        var result = Identity;
        var addend = point;
        var remaining = scalar;
        while (remaining > 0)
        {
            if (!remaining.IsEven)
            {
                result = Add(result, addend);
            }

            addend = DoublePoint(addend);
            remaining >>= 1;
        }

        return result;
    }

    private void EnsureOwned(WeierstrassPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        if (!ReferenceEquals(this, point.Curve))
        {
            throw new ArgumentException("Point belongs to a different curve.", nameof(point));
        }
    }
}
