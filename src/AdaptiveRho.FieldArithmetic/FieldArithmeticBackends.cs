using System.Numerics;

namespace AdaptiveRho.FieldArithmetic;

public interface IFieldArithmeticBackend
{
    PrimeModulus Modulus { get; }
    string Representation { get; }
    FieldOperationCounter? Counter { get; }
    BackendFieldElement Create(BigInteger canonicalValue);
    BigInteger ToCanonical(BackendFieldElement value);
    BackendFieldElement Add(BackendFieldElement left, BackendFieldElement right);
    BackendFieldElement Subtract(BackendFieldElement left, BackendFieldElement right);
    BackendFieldElement Multiply(BackendFieldElement left, BackendFieldElement right);
    BackendFieldElement Square(BackendFieldElement value);
    BackendFieldElement Inverse(BackendFieldElement value);
}

public readonly struct BackendFieldElement : IEquatable<BackendFieldElement>
{
    internal BackendFieldElement(IFieldArithmeticBackend backend, BigInteger storage)
    {
        Backend = backend;
        Storage = storage;
    }

    internal IFieldArithmeticBackend Backend { get; }
    internal BigInteger Storage { get; }
    public BigInteger ToCanonical() => Backend?.ToCanonical(this) ??
        throw new InvalidOperationException("A default backend field element has no owner.");

    public bool Equals(BackendFieldElement other) =>
        ReferenceEquals(Backend, other.Backend) && Storage == other.Storage;
    public override bool Equals(object? obj) => obj is BackendFieldElement other && Equals(other);
    public override int GetHashCode() => HashCode.Combine(Backend, Storage);
    public static bool operator ==(BackendFieldElement left, BackendFieldElement right) => left.Equals(right);
    public static bool operator !=(BackendFieldElement left, BackendFieldElement right) => !left.Equals(right);
}

public sealed class CanonicalBigIntegerFieldArithmetic : IFieldArithmeticBackend
{
    public CanonicalBigIntegerFieldArithmetic(PrimeModulus modulus, FieldOperationCounter? counter = null)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        Modulus = modulus;
        Counter = counter;
    }

    public PrimeModulus Modulus { get; }
    public string Representation => "canonical-biginteger";
    public FieldOperationCounter? Counter { get; }
    public BackendFieldElement Create(BigInteger canonicalValue) => new(this, Normalize(canonicalValue));
    public BigInteger ToCanonical(BackendFieldElement value) { EnsureOwned(value); return value.Storage; }
    public BackendFieldElement Add(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordAdditionOrSubtraction(); return Create(left.Storage + right.Storage);
    }
    public BackendFieldElement Subtract(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordAdditionOrSubtraction(); return Create(left.Storage - right.Storage);
    }
    public BackendFieldElement Multiply(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordMultiplication(); return Create(left.Storage * right.Storage);
    }
    public BackendFieldElement Square(BackendFieldElement value)
    {
        EnsureOwned(value); Counter?.RecordSquare(); return Create(value.Storage * value.Storage);
    }
    public BackendFieldElement Inverse(BackendFieldElement value)
    {
        EnsureOwned(value); Counter?.RecordInverse();
        return Create(new FieldElement(value.Storage, Modulus).Inverse().Value);
    }

    private BigInteger Normalize(BigInteger value)
    {
        var result = value % Modulus.Value;
        return result.Sign < 0 ? result + Modulus.Value : result;
    }
    private void EnsureOwned(params BackendFieldElement[] values)
    {
        if (values.Any(value => !ReferenceEquals(this, value.Backend)))
            throw new ArgumentException("Backend field elements have different owners.");
    }
}

/// <summary>BigInteger Montgomery domain with R=2^k and REDC reduction.</summary>
public sealed class MontgomeryBigIntegerFieldArithmetic : IFieldArithmeticBackend
{
    private readonly int _shift;
    private readonly BigInteger _mask;
    private readonly BigInteger _negativeModulusInverse;
    private readonly BigInteger _rModulus;

    public MontgomeryBigIntegerFieldArithmetic(PrimeModulus modulus, FieldOperationCounter? counter = null)
    {
        ArgumentNullException.ThrowIfNull(modulus);
        Modulus = modulus;
        Counter = counter;
        var bits = GetBitLength(modulus.Value);
        _shift = ((bits + 63) / 64) * 64;
        var r = BigInteger.One << _shift;
        _mask = r - 1;
        _negativeModulusInverse = (-ModInverse(modulus.Value, r)) & _mask;
        _rModulus = r % modulus.Value;
    }

    public PrimeModulus Modulus { get; }
    public string Representation => "montgomery-biginteger";
    public FieldOperationCounter? Counter { get; }
    public BackendFieldElement Create(BigInteger canonicalValue) =>
        new(this, Normalize(canonicalValue) * _rModulus % Modulus.Value);
    public BigInteger ToCanonical(BackendFieldElement value) { EnsureOwned(value); return Reduce(value.Storage); }
    public BackendFieldElement Add(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordAdditionOrSubtraction();
        var sum = left.Storage + right.Storage;
        return new(this, sum >= Modulus.Value ? sum - Modulus.Value : sum);
    }
    public BackendFieldElement Subtract(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordAdditionOrSubtraction();
        var difference = left.Storage - right.Storage;
        return new(this, difference.Sign < 0 ? difference + Modulus.Value : difference);
    }
    public BackendFieldElement Multiply(BackendFieldElement left, BackendFieldElement right)
    {
        EnsureOwned(left, right); Counter?.RecordMultiplication(); return new(this, Reduce(left.Storage * right.Storage));
    }
    public BackendFieldElement Square(BackendFieldElement value)
    {
        EnsureOwned(value); Counter?.RecordSquare(); return new(this, Reduce(value.Storage * value.Storage));
    }
    public BackendFieldElement Inverse(BackendFieldElement value)
    {
        EnsureOwned(value); Counter?.RecordInverse();
        var canonical = ToCanonical(value);
        return Create(new FieldElement(canonical, Modulus).Inverse().Value);
    }

    private BigInteger Reduce(BigInteger value)
    {
        var m = (value * _negativeModulusInverse) & _mask;
        var reduced = (value + m * Modulus.Value) >> _shift;
        return reduced >= Modulus.Value ? reduced - Modulus.Value : reduced;
    }
    private BigInteger Normalize(BigInteger value)
    {
        var result = value % Modulus.Value;
        return result.Sign < 0 ? result + Modulus.Value : result;
    }
    private void EnsureOwned(params BackendFieldElement[] values)
    {
        if (values.Any(value => !ReferenceEquals(this, value.Backend)))
            throw new ArgumentException("Backend field elements have different owners.");
    }
    private static int GetBitLength(BigInteger value)
    {
        var bytes = value.ToByteArray(isUnsigned: true, isBigEndian: true);
        var leading = BitOperations.LeadingZeroCount(bytes[0]) - 24;
        return bytes.Length * 8 - leading;
    }
    private static BigInteger ModInverse(BigInteger value, BigInteger modulus)
    {
        var oldR = modulus;
        var r = value;
        var oldT = BigInteger.Zero;
        var t = BigInteger.One;
        while (!r.IsZero)
        {
            var quotient = oldR / r;
            (oldR, r) = (r, oldR - quotient * r);
            (oldT, t) = (t, oldT - quotient * t);
        }
        var result = oldT % modulus;
        return result.Sign < 0 ? result + modulus : result;
    }
}
