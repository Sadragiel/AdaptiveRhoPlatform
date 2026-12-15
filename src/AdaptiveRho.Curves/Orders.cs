using System.Numerics;

namespace AdaptiveRho.Curves;

public readonly record struct FullCurveOrder
{
    public FullCurveOrder(BigInteger value)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(value);
        Value = value;
    }

    public BigInteger Value { get; }
}

public readonly record struct SubgroupOrder
{
    public SubgroupOrder(BigInteger value)
    {
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(value, BigInteger.One);
        Value = value;
    }

    public BigInteger Value { get; }
}
