using System.Buffers.Binary;
using System.Numerics;
using System.Security.Cryptography;
using AdaptiveRho.Curves;

namespace AdaptiveRho.Walks;

public sealed record WalkState(WeierstrassPoint Point, BigInteger A, BigInteger B, int? LastIncrementIndex)
{
    internal NativeWalkFrame? NativeFrame { get; init; }
}

public sealed class RAddingWalkKernel
{
    private readonly PrimeSubgroup _subgroup;
    private readonly WeierstrassPoint _target;
    private readonly WalkConfiguration _configuration;
    private readonly Func<WeierstrassPoint, int, WeierstrassPoint> _add;
    private readonly bool[,] _inversePairs;
    private readonly NativeWalkArithmetic? _native;

    public RAddingWalkKernel(
        PrimeSubgroup subgroup, WeierstrassPoint target, WalkConfiguration configuration,
        DirectCurveModelConversion? conversion = null)
    {
        ArgumentNullException.ThrowIfNull(subgroup);
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(configuration);
        if (!subgroup.Contains(target)) throw new ArgumentException("Target must belong to the configured prime subgroup.", nameof(target));
        _subgroup = subgroup;
        _target = target;
        _configuration = configuration;
        ValidateIncrementEquations();
        _inversePairs = BuildInversePairs();
        if (configuration.Features.RejectInversePairs && HasDistinctInversePair())
            throw new ArgumentException("Configuration contains a distinct inverse increment pair rejected by its feature flags.", nameof(configuration));
        if (configuration.Features.ShortCycleBound > 0) ValidateNoShortCycle(configuration.Features.ShortCycleBound);
        if (WalkConfiguration.IsNative(configuration.ArithmeticMode))
        {
            _native = new NativeWalkArithmetic(this, conversion);
            _add = (_, _) => throw new InvalidOperationException("Native arithmetic uses its owned state path.");
        }
        else _add = CreateArithmetic(conversion);
    }

    public WalkConfiguration Configuration => _configuration;
    public PrimeSubgroup Subgroup => _subgroup;
    public WeierstrassPoint Target => _target;
    public NativeWalkMetrics? NativeMetrics => _native?.Snapshot();
    public NativeConversionReceipt? NativeConversion => _native?.ConversionReceipt;

    public WalkState CreateState(BigInteger a, BigInteger b)
    {
        var n = _subgroup.Order.Value;
        a = Mod(a, n); b = Mod(b, n);
        var point = _subgroup.Curve.Add(
            _subgroup.Curve.Multiply(_subgroup.Generator, a),
            _subgroup.Curve.Multiply(_target, b));
        var state = new WalkState(point, a, b, null);
        state = Canonicalize(state);
        return _native is null ? state : _native.Import(state);
    }

    public WalkState Advance(WalkState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        if (_native is not null) return _native.Advance(state);
        if (!_subgroup.Contains(state.Point)) throw new ArgumentException("Walk state is outside the subgroup.", nameof(state));
        var tag = ComputeTag(state.Point);
        var incrementIndex = SelectIncrement(tag, state.LastIncrementIndex);
        var increment = _configuration.Increments[incrementIndex];
        var n = _subgroup.Order.Value;
        var next = new WalkState(
            _add(state.Point, incrementIndex),
            Mod(state.A + increment.Alpha, n),
            Mod(state.B + increment.Beta, n),
            incrementIndex);
        next = Canonicalize(next);
        if (_configuration.Features.AssertInvariant) AssertInvariant(next);
        return next;
    }

    public int ComputeTag(WeierstrassPoint point)
    {
        if (!_subgroup.Curve.Contains(point)) throw new ArgumentException("Tag input belongs to another curve.", nameof(point));
        if (point.IsIdentity) return 0;
        if (_configuration.Partition == WalkPartition.XModR)
            return (int)(point.X.Value % _configuration.R);
        var x = point.X.Value.ToByteArray(isUnsigned: true, isBigEndian: true);
        var y = point.Y.Value.ToByteArray(isUnsigned: true, isBigEndian: true);
        var input = new byte[8 + x.Length + y.Length];
        BinaryPrimitives.WriteInt32BigEndian(input, x.Length);
        x.CopyTo(input, 4);
        BinaryPrimitives.WriteInt32BigEndian(input.AsSpan(4 + x.Length), y.Length);
        y.CopyTo(input, 8 + x.Length);
        var digest = SHA256.HashData(input);
        return (int)(BinaryPrimitives.ReadUInt64BigEndian(digest) % (ulong)_configuration.R);
    }

    public void AssertInvariant(WalkState state)
    {
        var expected = _subgroup.Curve.Add(
            _subgroup.Curve.Multiply(_subgroup.Generator, state.A),
            _subgroup.Curve.Multiply(_target, state.B));
        if (!expected.Equals(state.Point)) throw new InvalidOperationException("Walk invariant X=aP+bQ was violated.");
    }

    internal int SelectIncrement(int tag, int? previous)
    {
        for (var offset = 0; offset < _configuration.R; offset++)
        {
            var index = _configuration.TagMapping[(tag + offset) % _configuration.R];
            if (!_configuration.Features.NonBacktracking || previous is null || !_inversePairs[previous.Value, index]) return index;
        }
        throw new InvalidOperationException("Non-backtracking has no admissible increment.");
    }

    private WalkState Canonicalize(WalkState state)
    {
        if (!_configuration.Features.NegationCanonicalization || state.Point.IsIdentity) return state;
        var negativeY = (-state.Point.Y).Value;
        if (state.Point.Y.Value <= negativeY) return state;
        var n = _subgroup.Order.Value;
        return state with
        {
            Point = _subgroup.Curve.Negate(state.Point),
            A = Mod(-state.A, n), B = Mod(-state.B, n),
        };
    }

    private Func<WeierstrassPoint, int, WeierstrassPoint> CreateArithmetic(DirectCurveModelConversion? conversion)
    {
        if (_configuration.ArithmeticMode == WalkArithmeticMode.AffineWeierstrass)
            return (point, index) => _subgroup.Curve.Add(point, _configuration.Increments[index].Point);
        if (_configuration.ArithmeticMode == WalkArithmeticMode.JacobianWeierstrass)
        {
            var arithmetic = new JacobianWeierstrassArithmetic(_subgroup.Curve);
            var increments = _configuration.Increments.Select(entry => arithmetic.Precompute(entry.Point)).ToArray();
            return (point, index) => arithmetic.ToAffine(arithmetic.AddMixed(arithmetic.FromAffine(point), increments[index]));
        }
        if (conversion is null || !ReferenceEquals(conversion.Weierstrass, _subgroup.Curve))
            throw new ArgumentException("Extended Edwards mode requires the direct conversion for this exact curve.", nameof(conversion));
        var extended = new ExtendedEdwardsArithmetic(conversion.Edwards);
        var mapped = _configuration.Increments.Select(entry => conversion.ToEdwards(entry.Point)).ToArray();
        if (mapped.Any(result => result.State != PointMapState.Mapped || result.Point is null))
            throw new ArgumentException("Every increment must map to a finite Edwards point.", nameof(conversion));
        var precomputed = mapped.Select(result => extended.Precompute(result.Point!)).ToArray();
        return (point, index) =>
        {
            var edwards = conversion.ToEdwards(point);
            if (edwards.State != PointMapState.Mapped || edwards.Point is null)
                throw new InvalidOperationException("Walk reached a point exceptional for the affine model boundary.");
            var sum = extended.ToAffine(extended.AddMixed(extended.FromAffine(edwards.Point), precomputed[index]));
            var montgomery = conversion.ToMontgomery(sum);
            if (montgomery.State != PointMapState.Mapped || montgomery.Point is null)
                throw new InvalidOperationException("Extended result is exceptional at the affine model boundary.");
            return conversion.ToWeierstrass(montgomery.Point);
        };
    }

    private void ValidateIncrementEquations()
    {
        var curve = _subgroup.Curve;
        foreach (var entry in _configuration.Increments)
        {
            if (!_subgroup.Contains(entry.Point)) throw new ArgumentException("An increment is outside the subgroup.", nameof(_configuration));
            var expected = curve.Add(curve.Multiply(_subgroup.Generator, entry.Alpha), curve.Multiply(_target, entry.Beta));
            if (!expected.Equals(entry.Point)) throw new ArgumentException("Increment does not equal alpha*P + beta*Q.", nameof(_configuration));
        }
    }

    private bool[,] BuildInversePairs()
    {
        var result = new bool[_configuration.R, _configuration.R];
        for (var left = 0; left < _configuration.R; left++)
            for (var right = 0; right < _configuration.R; right++)
                result[left, right] = _subgroup.Curve.Add(_configuration.Increments[left].Point, _configuration.Increments[right].Point).IsIdentity;
        return result;
    }

    private bool HasDistinctInversePair()
    {
        for (var left = 0; left < _configuration.R; left++)
            for (var right = left + 1; right < _configuration.R; right++)
                if (_inversePairs[left, right]) return true;
        return false;
    }

    private void ValidateNoShortCycle(int bound)
    {
        void Search(WeierstrassPoint sum, int depth, int firstIndex)
        {
            if (depth > 0 && sum.IsIdentity) throw new ArgumentException($"Increment relation of length {depth} is rejected.");
            if (depth == bound) return;
            for (var index = firstIndex; index < _configuration.R; index++)
                Search(_subgroup.Curve.Add(sum, _configuration.Increments[index].Point), depth + 1, index);
        }
        Search(_subgroup.Curve.Identity, 0, 0);
    }

    private static BigInteger Mod(BigInteger value, BigInteger modulus)
    {
        var result = value % modulus;
        return result.Sign < 0 ? result + modulus : result;
    }
}
