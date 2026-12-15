using System.Buffers.Binary;
using System.Numerics;
using System.Security.Cryptography;

namespace AdaptiveRho.Domain;

public interface IDeterministicRandomSource
{
    void Fill(Span<byte> destination);

    BigInteger NextBigInteger(BigInteger exclusiveUpperBound);
}

/// <summary>Reproducible SHA-256 counter stream with unbiased bounded sampling.</summary>
public sealed class Sha256CounterRandomSource : IDeterministicRandomSource
{
    private readonly byte[] _seed;
    private ulong _counter;

    public Sha256CounterRandomSource(ReadOnlySpan<byte> seed)
    {
        if (seed.IsEmpty)
        {
            throw new ArgumentException("A deterministic seed cannot be empty.", nameof(seed));
        }

        _seed = seed.ToArray();
    }

    public void Fill(Span<byte> destination)
    {
        Span<byte> counterBytes = stackalloc byte[sizeof(ulong)];
        var offset = 0;
        while (offset < destination.Length)
        {
            BinaryPrimitives.WriteUInt64BigEndian(counterBytes, _counter++);
            var input = new byte[_seed.Length + counterBytes.Length];
            _seed.CopyTo(input, 0);
            counterBytes.CopyTo(input.AsSpan(_seed.Length));
            var digest = SHA256.HashData(input);
            var length = Math.Min(digest.Length, destination.Length - offset);
            digest.AsSpan(0, length).CopyTo(destination[offset..]);
            offset += length;
        }
    }

    public BigInteger NextBigInteger(BigInteger exclusiveUpperBound)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(exclusiveUpperBound);

        var byteCount = exclusiveUpperBound.GetByteCount(isUnsigned: true);
        var buffer = new byte[byteCount];
        var rejectionLimit = BigInteger.One << (byteCount * 8);
        rejectionLimit -= rejectionLimit % exclusiveUpperBound;

        while (true)
        {
            Fill(buffer);
            var candidate = new BigInteger(buffer, isUnsigned: true, isBigEndian: true);
            if (candidate < rejectionLimit)
            {
                return candidate % exclusiveUpperBound;
            }
        }
    }
}
