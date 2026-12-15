using System.Numerics;

namespace AdaptiveRho.FieldArithmetic;

/// <summary>Validated odd prime modulus owned by field elements.</summary>
public sealed class PrimeModulus : IEquatable<PrimeModulus>
{
    private static readonly ulong[] Deterministic64BitWitnesses =
        [2, 325, 9_375, 28_178, 450_775, 9_780_504, 1_795_265_022];

    private static readonly int[] LargeWitnesses =
        [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97];

    public PrimeModulus(BigInteger value)
    {
        if (value < 3 || value.IsEven)
        {
            throw new ArgumentOutOfRangeException(nameof(value), "A field modulus must be an odd prime of at least 3.");
        }

        if (!IsPrime(value))
        {
            throw new ArgumentException("The modulus is composite.", nameof(value));
        }

        Value = value;
    }

    public BigInteger Value { get; }

    /// <summary>
    /// Deterministic for values up to 64 bits. Larger values use a deterministic
    /// fixed-witness probable-prime screen suitable for accepted named research primes.
    /// </summary>
    public static bool IsPrime(BigInteger candidate)
    {
        if (candidate < 2)
        {
            return false;
        }

        foreach (var smallPrime in LargeWitnesses)
        {
            if (candidate == smallPrime)
            {
                return true;
            }

            if (candidate % smallPrime == 0)
            {
                return false;
            }
        }

        if (candidate.IsEven)
        {
            return false;
        }

        var witnesses = candidate <= ulong.MaxValue
            ? Deterministic64BitWitnesses.Select(value => new BigInteger(value))
            : LargeWitnesses.Select(value => new BigInteger(value));
        return MillerRabin(candidate, witnesses);
    }

    public bool Equals(PrimeModulus? other) => other is not null && Value == other.Value;

    public override bool Equals(object? obj) => obj is PrimeModulus other && Equals(other);

    public override int GetHashCode() => Value.GetHashCode();

    public override string ToString() => Value.ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static bool MillerRabin(BigInteger candidate, IEnumerable<BigInteger> witnesses)
    {
        var d = candidate - 1;
        var s = 0;
        while (d.IsEven)
        {
            d >>= 1;
            s++;
        }

        foreach (var rawWitness in witnesses)
        {
            var witness = rawWitness % candidate;
            if (witness <= 1)
            {
                continue;
            }

            var x = BigInteger.ModPow(witness, d, candidate);
            if (x == 1 || x == candidate - 1)
            {
                continue;
            }

            var composite = true;
            for (var round = 1; round < s; round++)
            {
                x = x * x % candidate;
                if (x == candidate - 1)
                {
                    composite = false;
                    break;
                }
            }

            if (composite)
            {
                return false;
            }
        }

        return true;
    }
}
