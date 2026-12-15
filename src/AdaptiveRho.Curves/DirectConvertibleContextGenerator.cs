using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Curves;

/// <summary>Generates curves with a known direct same-field conversion witness.</summary>
public static class DirectConvertibleContextGenerator
{
    public static DirectCurveModelConversion Generate(
        PrimeModulus modulus,
        ConversionContextMetadata metadata,
        IDeterministicRandomSource random,
        FullCurveOrder? fullOrder = null,
        int maximumAttempts = 256)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        ArgumentNullException.ThrowIfNull(metadata);
        ArgumentNullException.ThrowIfNull(random);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maximumAttempts);
        if (modulus.Value == 3)
        {
            throw new NotSupportedException("The direct generator requires characteristic other than 3.");
        }

        for (var attempt = 0; attempt < maximumAttempts; attempt++)
        {
            var alpha = new FieldElement(random.NextBigInteger(modulus.Value), modulus);
            var root = new FieldElement(random.NextBigInteger(modulus.Value - 1) + 1, modulus);
            var three = new FieldElement(3, modulus);
            var a = root.Square() - three * alpha.Square();
            var b = -alpha.Pow(3) - a * alpha;
            try
            {
                var curve = new ShortWeierstrassCurve(modulus, a.Value, b.Value, fullOrder);
                var assessment = CurveModelConverter.Analyze(curve, metadata, [alpha.Value], 0);
                if (assessment is { State: CurveConversionState.DirectBirational, Conversion: not null })
                {
                    return assessment.Conversion;
                }
            }
            catch (ArgumentException)
            {
                // Deterministically reject singular or inadmissible samples.
            }
        }

        throw new InvalidOperationException("Could not generate a directly convertible context within the attempt limit.");
    }
}
