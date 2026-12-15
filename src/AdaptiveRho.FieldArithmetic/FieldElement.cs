using System.Globalization;
using System.Numerics;

namespace AdaptiveRho.FieldArithmetic;

/// <summary>Canonical element of a specifically owned prime field.</summary>
public readonly struct FieldElement : IEquatable<FieldElement>
{
    private readonly PrimeModulus? _modulus;

    public FieldElement(BigInteger value, PrimeModulus modulus)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        _modulus = modulus;
        Value = Normalize(value, modulus.Value);
    }

    public BigInteger Value { get; }

    public PrimeModulus Modulus =>
        _modulus ?? throw new InvalidOperationException("A default field element has no modulus.");

    public bool IsZero => Value.IsZero;

    public FieldElement Square() => this * this;

    public FieldElement Inverse()
    {
        if (IsZero)
        {
            throw new DivideByZeroException("Zero has no multiplicative inverse.");
        }

        var oldR = Modulus.Value;
        var r = Value;
        var oldT = BigInteger.Zero;
        var t = BigInteger.One;
        while (!r.IsZero)
        {
            var quotient = oldR / r;
            (oldR, r) = (r, oldR - quotient * r);
            (oldT, t) = (t, oldT - quotient * t);
        }

        return new FieldElement(oldT, Modulus);
    }

    public FieldElement Pow(BigInteger exponent)
    {
        if (exponent.Sign < 0)
        {
            throw new ArgumentOutOfRangeException(nameof(exponent), "Exponent must be nonnegative.");
        }

        return new FieldElement(BigInteger.ModPow(Value, exponent, Modulus.Value), Modulus);
    }

    /// <summary>Finds a canonical square root using Tonelli-Shanks when one exists.</summary>
    public bool TrySquareRoot(out FieldElement root)
    {
        if (IsZero)
        {
            root = this;
            return true;
        }

        var prime = Modulus.Value;
        if (BigInteger.ModPow(Value, (prime - 1) / 2, prime) != BigInteger.One)
        {
            root = default;
            return false;
        }

        BigInteger candidate;
        if (prime % 4 == 3)
        {
            candidate = BigInteger.ModPow(Value, (prime + 1) / 4, prime);
        }
        else
        {
            var q = prime - 1;
            var s = 0;
            while (q.IsEven)
            {
                q >>= 1;
                s++;
            }

            var nonResidue = new BigInteger(2);
            while (BigInteger.ModPow(nonResidue, (prime - 1) / 2, prime) != prime - 1)
            {
                nonResidue++;
            }

            var c = BigInteger.ModPow(nonResidue, q, prime);
            var x = BigInteger.ModPow(Value, (q + 1) / 2, prime);
            var t = BigInteger.ModPow(Value, q, prime);
            var m = s;
            while (t != BigInteger.One)
            {
                var i = 1;
                var squared = t * t % prime;
                while (squared != BigInteger.One)
                {
                    squared = squared * squared % prime;
                    i++;
                    if (i >= m)
                    {
                        root = default;
                        return false;
                    }
                }

                var b = BigInteger.ModPow(c, BigInteger.One << (m - i - 1), prime);
                x = x * b % prime;
                var bSquared = b * b % prime;
                t = t * bSquared % prime;
                c = bSquared;
                m = i;
            }

            candidate = x;
        }

        candidate = BigInteger.Min(candidate, prime - candidate);
        root = new FieldElement(candidate, Modulus);
        return true;
    }

    public static FieldElement operator +(FieldElement left, FieldElement right)
    {
        EnsureSameField(left, right);
        return new FieldElement(left.Value + right.Value, left.Modulus);
    }

    public static FieldElement operator -(FieldElement left, FieldElement right)
    {
        EnsureSameField(left, right);
        return new FieldElement(left.Value - right.Value, left.Modulus);
    }

    public static FieldElement operator -(FieldElement value) =>
        new(-value.Value, value.Modulus);

    public static FieldElement operator *(FieldElement left, FieldElement right)
    {
        EnsureSameField(left, right);
        return new FieldElement(left.Value * right.Value, left.Modulus);
    }

    public static FieldElement operator /(FieldElement left, FieldElement right)
    {
        EnsureSameField(left, right);
        return left * right.Inverse();
    }

    public bool Equals(FieldElement other) =>
        _modulus is not null &&
        other._modulus is not null &&
        Value == other.Value &&
        _modulus.Equals(other._modulus);

    public override bool Equals(object? obj) => obj is FieldElement other && Equals(other);

    public override int GetHashCode() => HashCode.Combine(Value, _modulus);

    public static bool operator ==(FieldElement left, FieldElement right) => left.Equals(right);

    public static bool operator !=(FieldElement left, FieldElement right) => !left.Equals(right);

    public override string ToString() =>
        $"{Value.ToString(CultureInfo.InvariantCulture)} (mod {Modulus})";

    private static BigInteger Normalize(BigInteger value, BigInteger modulus)
    {
        var result = value % modulus;
        return result.Sign < 0 ? result + modulus : result;
    }

    private static void EnsureSameField(FieldElement left, FieldElement right)
    {
        if (!left.Modulus.Equals(right.Modulus))
        {
            throw new ArgumentException("Field elements belong to different moduli.");
        }
    }
}
