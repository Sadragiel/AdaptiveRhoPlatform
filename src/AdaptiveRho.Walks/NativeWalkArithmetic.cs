using System.Diagnostics;
using System.Numerics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using AdaptiveRho.Curves;

namespace AdaptiveRho.Walks;

public sealed record NativeWalkMetrics(long Steps, long BoundaryValidations, long Normalizations,
    long GroupTicks, long NormalizationTicks, long TagTicks, long StopwatchFrequency);

public sealed record NativeConversionReceipt(string Version, string Modulus, string WeierstrassA,
    string WeierstrassB, string Alpha, string Scale, string EdwardsA, string EdwardsD, string Sha256);

// Private-to-assembly capability: a public record copied with changed coefficients
// or point cannot reuse the trusted native state. Persistence carries only public
// coordinates/coefficient state and revalidates on first import.
internal sealed record NativeWalkFrame(NativeWalkArithmetic Owner, object NativePoint,
    WeierstrassPoint Point, BigInteger A, BigInteger B, int? Previous);

internal sealed class NativeWalkArithmetic
{
    private readonly RAddingWalkKernel _kernel;
    private readonly JacobianWeierstrassArithmetic? _jacobian;
    private readonly ExtendedEdwardsArithmetic? _edwards;
    private readonly DirectCurveModelConversion? _conversion;
    private readonly JacobianAffineIncrement[]? _jacobianIncrements;
    private readonly EdwardsAffineIncrement[]? _edwardsIncrements;
    private long _steps, _validations, _normalizations, _groupTicks, _normalizationTicks, _tagTicks;

    public NativeWalkArithmetic(RAddingWalkKernel kernel, DirectCurveModelConversion? conversion)
    {
        _kernel = kernel;
        var curve = kernel.Subgroup.Curve;
        if (curve.Modulus.Value.GetBitLength() > 255)
            throw new NotSupportedException("Native research arithmetic is bounded to 255-bit fields.");
        if (kernel.Configuration.ArithmeticMode == WalkArithmeticMode.NativeJacobianV2)
        {
            _jacobian = new(curve);
            _jacobianIncrements = kernel.Configuration.Increments.Select(i => _jacobian.Precompute(i.Point)).ToArray();
        }
        else
        {
            var config = kernel.Configuration;
            _conversion = conversion ?? CurveModelConverter.Analyze(curve,
                new(config.ContextId, config.CurveId, config.SubgroupId)).Conversion
                ?? throw new ArgumentException("Native Edwards requires a supported direct conversion.");
            if (!ReferenceEquals(_conversion.Weierstrass, curve)) throw new ArgumentException("Wrong conversion context.");
            _edwards = new(_conversion.Edwards);
            _edwardsIncrements = config.Increments.Select(i => _edwards.Precompute(Map(i.Point))).ToArray();
        }
    }

    public NativeWalkMetrics Snapshot() => new(Interlocked.Read(ref _steps), Interlocked.Read(ref _validations),
        Interlocked.Read(ref _normalizations), Interlocked.Read(ref _groupTicks),
        Interlocked.Read(ref _normalizationTicks), Interlocked.Read(ref _tagTicks), Stopwatch.Frequency);

    public NativeConversionReceipt? ConversionReceipt
    {
        get
        {
            if (_conversion is null) return null; // explicit Jacobian path, never a disguised Edwards fallback
            var c = _conversion;
            var values = new[] { c.Weierstrass.Modulus.Value, c.Weierstrass.A.Value, c.Weierstrass.B.Value,
                c.Alpha.Value, c.Scale.Value, c.Edwards.A.Value, c.Edwards.D.Value }
                .Select(n => n.ToString(CultureInfo.InvariantCulture)).ToArray();
            const string version = "direct-weierstrass-edwards.1";
            var hash = "sha256:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(version + "|" + string.Join("|", values)))).ToLowerInvariant();
            return new(version, values[0], values[1], values[2], values[3], values[4], values[5], values[6], hash);
        }
    }

    public WalkState Import(WalkState state)
    {
        var q = _kernel.Subgroup.Order.Value;
        if (state.A < 0 || state.A >= q || state.B < 0 || state.B >= q ||
            state.LastIncrementIndex is { } previous && (previous < 0 || previous >= _kernel.Configuration.R) ||
            !_kernel.Subgroup.Contains(state.Point))
            throw new ArgumentException("Invalid native walk boundary state.", nameof(state));
        _kernel.AssertInvariant(state);
        if (_kernel.Configuration.Features.NegationCanonicalization && !state.Point.IsIdentity &&
            state.Point.Y.Value > (-state.Point.Y).Value)
            throw new ArgumentException("Noncanonical imported state.", nameof(state));
        Interlocked.Increment(ref _validations);
        object native = _jacobian is not null ? _jacobian.FromAffine(state.Point) : _edwards!.FromAffine(Map(state.Point));
        return Attach(state, native);
    }

    public WalkState Advance(WalkState state)
    {
        var frame = state.NativeFrame;
        if (frame is null || !ReferenceEquals(frame.Owner, this) || !ReferenceEquals(frame.Point, state.Point) ||
            frame.A != state.A || frame.B != state.B || frame.Previous != state.LastIncrementIndex)
        {
            state = Import(state);
            frame = state.NativeFrame!;
        }
        var started = Stopwatch.GetTimestamp();
        var index = _kernel.SelectIncrement(_kernel.ComputeTag(state.Point), state.LastIncrementIndex);
        Interlocked.Add(ref _tagTicks, Stopwatch.GetTimestamp() - started);
        started = Stopwatch.GetTimestamp();
        object native = _jacobian is not null
            ? _jacobian.AddMixed((JacobianWeierstrassPoint)frame.NativePoint, _jacobianIncrements![index])
            : _edwards!.AddMixed((ExtendedEdwardsPoint)frame.NativePoint, _edwardsIncrements![index]);
        Interlocked.Add(ref _groupTicks, Stopwatch.GetTimestamp() - started);
        started = Stopwatch.GetTimestamp();
        var point = _jacobian is not null ? _jacobian.ToAffine((JacobianWeierstrassPoint)native)
            : _edwards!.ToWeierstrass((ExtendedEdwardsPoint)native, _conversion!);
        Interlocked.Add(ref _normalizationTicks, Stopwatch.GetTimestamp() - started);
        if (!point.IsIdentity) Interlocked.Increment(ref _normalizations);
        var increment = _kernel.Configuration.Increments[index];
        var q = _kernel.Subgroup.Order.Value;
        var a = Mod(state.A + increment.Alpha, q);
        var b = Mod(state.B + increment.Beta, q);
        if (_kernel.Configuration.Features.NegationCanonicalization && !point.IsIdentity && point.Y.Value > (-point.Y).Value)
        {
            point = _kernel.Subgroup.Curve.Negate(point);
            a = Mod(-a, q); b = Mod(-b, q);
            native = _jacobian is not null ? _jacobian.Negate((JacobianWeierstrassPoint)native)
                : _edwards!.Negate((ExtendedEdwardsPoint)native);
        }
        var result = Attach(new(point, a, b, index), native);
        if (_kernel.Configuration.Features.AssertInvariant) _kernel.AssertInvariant(result);
        Interlocked.Increment(ref _steps);
        return result;
    }

    private WalkState Attach(WalkState state, object native) => state with
    { NativeFrame = new(this, native, state.Point, state.A, state.B, state.LastIncrementIndex) };

    private EdwardsPoint Map(WeierstrassPoint point)
    {
        var mapped = _conversion!.ToEdwards(point);
        return mapped.State == PointMapState.Mapped && mapped.Point is not null ? mapped.Point
            : throw new InvalidOperationException("Point is exceptional for the selected direct Edwards model.");
    }

    private static BigInteger Mod(BigInteger value, BigInteger modulus) => (value % modulus + modulus) % modulus;
}
