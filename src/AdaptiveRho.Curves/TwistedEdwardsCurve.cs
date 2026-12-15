using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Affine twisted-Edwards curve ax^2 + y^2 = 1 + dx^2y^2.</summary>
public sealed class TwistedEdwardsCurve
{
    public TwistedEdwardsCurve(PrimeModulus modulus, FieldElement a, FieldElement d)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        if (!a.Modulus.Equals(modulus) || !d.Modulus.Equals(modulus))
        {
            throw new ArgumentException("Parameters must belong to the curve field.");
        }
        if (a.IsZero || d.IsZero || a == d)
        {
            throw new ArgumentException("A twisted-Edwards curve requires nonzero, distinct a and d.");
        }

        Modulus = modulus;
        A = a;
        D = d;
        Identity = new EdwardsPoint(this, new FieldElement(0, modulus), new FieldElement(1, modulus));
    }

    public PrimeModulus Modulus { get; }
    public FieldElement A { get; }
    public FieldElement D { get; }
    public EdwardsPoint Identity { get; }

    public EdwardsPoint Point(BigInteger x, BigInteger y)
    {
        var fieldX = new FieldElement(x, Modulus);
        var fieldY = new FieldElement(y, Modulus);
        if (!ContainsCoordinates(fieldX, fieldY))
        {
            throw new ArgumentException("Coordinates do not lie on this twisted-Edwards curve.");
        }
        return new EdwardsPoint(this, fieldX, fieldY);
    }

    public bool ContainsCoordinates(FieldElement x, FieldElement y)
    {
        if (!x.Modulus.Equals(Modulus) || !y.Modulus.Equals(Modulus)) return false;
        var one = new FieldElement(1, Modulus);
        return A * x.Square() + y.Square() == one + D * x.Square() * y.Square();
    }

    public EdwardsPoint Negate(EdwardsPoint point)
    {
        EnsureOwned(point);
        return new EdwardsPoint(this, -point.X, point.Y);
    }

    public EdwardsPoint Add(EdwardsPoint left, EdwardsPoint right)
    {
        EnsureOwned(left);
        EnsureOwned(right);
        var one = new FieldElement(1, Modulus);
        var product = D * left.X * right.X * left.Y * right.Y;
        var xDenominator = one + product;
        var yDenominator = one - product;
        if (xDenominator.IsZero || yDenominator.IsZero)
        {
            throw new InvalidOperationException("The affine twisted-Edwards addition map is exceptional for this pair.");
        }

        var x = (left.X * right.Y + left.Y * right.X) / xDenominator;
        var y = (left.Y * right.Y - A * left.X * right.X) / yDenominator;
        return new EdwardsPoint(this, x, y);
    }

    public EdwardsPoint Multiply(EdwardsPoint point, BigInteger scalar)
    {
        EnsureOwned(point);
        if (scalar.Sign < 0) return Multiply(Negate(point), BigInteger.Negate(scalar));
        var result = Identity;
        var addend = point;
        while (scalar > 0)
        {
            if (!scalar.IsEven) result = Add(result, addend);
            addend = Add(addend, addend);
            scalar >>= 1;
        }
        return result;
    }

    private void EnsureOwned(EdwardsPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        if (!ReferenceEquals(this, point.Curve))
        {
            throw new ArgumentException("Point belongs to a different twisted-Edwards curve.", nameof(point));
        }
    }
}

public sealed class EdwardsPoint : IEquatable<EdwardsPoint>
{
    internal EdwardsPoint(TwistedEdwardsCurve curve, FieldElement x, FieldElement y)
    {
        Curve = curve;
        X = x;
        Y = y;
    }

    public TwistedEdwardsCurve Curve { get; }
    public FieldElement X { get; }
    public FieldElement Y { get; }
    public bool IsIdentity => X.IsZero && Y == new FieldElement(1, Curve.Modulus);

    public bool Equals(EdwardsPoint? other) =>
        other is not null && ReferenceEquals(Curve, other.Curve) && X == other.X && Y == other.Y;
    public override bool Equals(object? obj) => obj is EdwardsPoint other && Equals(other);
    public override int GetHashCode() => HashCode.Combine(Curve, X, Y);
}
