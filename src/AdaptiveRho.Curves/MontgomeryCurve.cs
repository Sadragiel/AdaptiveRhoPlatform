using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Affine Montgomery curve Bv^2 = u^3 + Au^2 + u.</summary>
public sealed class MontgomeryCurve
{
    public MontgomeryCurve(PrimeModulus modulus, FieldElement a, FieldElement b)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        if (!a.Modulus.Equals(modulus) || !b.Modulus.Equals(modulus))
        {
            throw new ArgumentException("Parameters must belong to the curve field.");
        }

        var four = new FieldElement(4, modulus);
        if (b.IsZero || a.Square() == four)
        {
            throw new ArgumentException("A Montgomery curve requires B != 0 and A^2 != 4.");
        }

        Modulus = modulus;
        A = a;
        B = b;
        Identity = new MontgomeryPoint(this, true);
    }

    public PrimeModulus Modulus { get; }
    public FieldElement A { get; }
    public FieldElement B { get; }
    public MontgomeryPoint Identity { get; }

    public MontgomeryPoint Point(BigInteger u, BigInteger v)
    {
        var fieldU = new FieldElement(u, Modulus);
        var fieldV = new FieldElement(v, Modulus);
        if (!ContainsCoordinates(fieldU, fieldV))
        {
            throw new ArgumentException("Coordinates do not lie on this Montgomery curve.");
        }

        return new MontgomeryPoint(this, false, fieldU, fieldV);
    }

    public bool ContainsCoordinates(FieldElement u, FieldElement v) =>
        u.Modulus.Equals(Modulus) &&
        v.Modulus.Equals(Modulus) &&
        B * v.Square() == u.Pow(3) + A * u.Square() + u;

    public MontgomeryPoint Negate(MontgomeryPoint point)
    {
        EnsureOwned(point);
        return point.IsIdentity ? Identity : new MontgomeryPoint(this, false, point.U, -point.V);
    }

    public MontgomeryPoint Add(MontgomeryPoint left, MontgomeryPoint right)
    {
        EnsureOwned(left);
        EnsureOwned(right);
        if (left.IsIdentity) return right;
        if (right.IsIdentity) return left;
        if (left.U == right.U)
        {
            return left.V + right.V == new FieldElement(0, Modulus)
                ? Identity
                : DoublePoint(left);
        }

        var slope = (right.V - left.V) / (right.U - left.U);
        var u = B * slope.Square() - A - left.U - right.U;
        var v = slope * (left.U - u) - left.V;
        return new MontgomeryPoint(this, false, u, v);
    }

    public MontgomeryPoint DoublePoint(MontgomeryPoint point)
    {
        EnsureOwned(point);
        if (point.IsIdentity || point.V.IsZero) return Identity;
        var one = new FieldElement(1, Modulus);
        var two = new FieldElement(2, Modulus);
        var three = new FieldElement(3, Modulus);
        var slope = (three * point.U.Square() + two * A * point.U + one) /
            (two * B * point.V);
        var u = B * slope.Square() - A - two * point.U;
        var v = slope * (point.U - u) - point.V;
        return new MontgomeryPoint(this, false, u, v);
    }

    public MontgomeryPoint Multiply(MontgomeryPoint point, BigInteger scalar)
    {
        EnsureOwned(point);
        if (scalar.Sign < 0) return Multiply(Negate(point), BigInteger.Negate(scalar));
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

    private void EnsureOwned(MontgomeryPoint point)
    {
        ArgumentNullException.ThrowIfNull(point);
        if (!ReferenceEquals(this, point.Curve))
        {
            throw new ArgumentException("Point belongs to a different Montgomery curve.", nameof(point));
        }
    }
}

public sealed class MontgomeryPoint : IEquatable<MontgomeryPoint>
{
    internal MontgomeryPoint(
        MontgomeryCurve curve,
        bool isIdentity,
        FieldElement u = default,
        FieldElement v = default)
    {
        Curve = curve;
        IsIdentity = isIdentity;
        _u = u;
        _v = v;
    }

    private readonly FieldElement _u;
    private readonly FieldElement _v;
    public MontgomeryCurve Curve { get; }
    public bool IsIdentity { get; }
    public FieldElement U => !IsIdentity ? _u : throw new InvalidOperationException("The identity has no affine u-coordinate.");
    public FieldElement V => !IsIdentity ? _v : throw new InvalidOperationException("The identity has no affine v-coordinate.");

    public bool Equals(MontgomeryPoint? other) =>
        other is not null &&
        ReferenceEquals(Curve, other.Curve) &&
        IsIdentity == other.IsIdentity &&
        (IsIdentity || (_u == other._u && _v == other._v));

    public override bool Equals(object? obj) => obj is MontgomeryPoint other && Equals(other);
    public override int GetHashCode() => IsIdentity ? HashCode.Combine(Curve, true) : HashCode.Combine(Curve, _u, _v);
}
