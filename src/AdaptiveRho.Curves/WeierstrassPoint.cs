using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

public sealed class WeierstrassPoint : IEquatable<WeierstrassPoint>
{
    internal WeierstrassPoint(
        ShortWeierstrassCurve curve,
        bool isIdentity,
        FieldElement x = default,
        FieldElement y = default)
    {
        Curve = curve;
        IsIdentity = isIdentity;
        _x = x;
        _y = y;
    }

    private readonly FieldElement _x;
    private readonly FieldElement _y;

    public ShortWeierstrassCurve Curve { get; }

    public bool IsIdentity { get; }

    public FieldElement X => !IsIdentity
        ? _x
        : throw new InvalidOperationException("The identity has no affine x-coordinate.");

    public FieldElement Y => !IsIdentity
        ? _y
        : throw new InvalidOperationException("The identity has no affine y-coordinate.");

    public bool Equals(WeierstrassPoint? other)
    {
        if (other is null || !ReferenceEquals(Curve, other.Curve) || IsIdentity != other.IsIdentity)
        {
            return false;
        }

        return IsIdentity || (_x == other._x && _y == other._y);
    }

    public override bool Equals(object? obj) => obj is WeierstrassPoint other && Equals(other);

    public override int GetHashCode() =>
        IsIdentity ? HashCode.Combine(Curve, true) : HashCode.Combine(Curve, _x, _y);

    public override string ToString() => IsIdentity ? "O" : $"({_x.Value}, {_y.Value})";
}
