using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>A validated prime-order subgroup bound to ord(generator).</summary>
public sealed class PrimeSubgroup
{
    public PrimeSubgroup(
        ShortWeierstrassCurve curve,
        WeierstrassPoint generator,
        SubgroupOrder order)
    {
        ArgumentNullException.ThrowIfNull(curve);
        ArgumentNullException.ThrowIfNull(generator);
        if (!curve.Contains(generator) || generator.IsIdentity)
        {
            throw new ArgumentException("Generator must be a non-identity point owned by the curve.", nameof(generator));
        }

        if (!PrimeModulus.IsPrime(order.Value))
        {
            throw new ArgumentException("This contract requires a prime subgroup order.", nameof(order));
        }

        if (curve.FullOrder is not { } fullOrder)
        {
            throw new ArgumentException(
                "Exact subgroup membership requires a declared full curve order.",
                nameof(curve));
        }

        if (fullOrder.Value % order.Value != 0)
        {
            throw new ArgumentException("Subgroup order must divide the declared full curve order.", nameof(order));
        }

        if (fullOrder.Value / order.Value % order.Value == 0)
        {
            throw new ArgumentException(
                "The prime order must occur only once in the full curve order for unambiguous membership testing.",
                nameof(order));
        }

        if (!curve.Multiply(generator, order.Value).IsIdentity)
        {
            throw new ArgumentException("The claim is invalid: ord(generator) is not the supplied subgroup order.", nameof(order));
        }

        Curve = curve;
        Generator = generator;
        Order = order;
    }

    public ShortWeierstrassCurve Curve { get; }

    public WeierstrassPoint Generator { get; }

    public SubgroupOrder Order { get; }

    public bool Contains(WeierstrassPoint point) =>
        Curve.Contains(point) && Curve.Multiply(point, Order.Value).IsIdentity;
}
