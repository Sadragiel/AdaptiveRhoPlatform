using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Text;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.Experiments;

/// <summary>Bounded arithmetic-only observations, not a large-subgroup ECDLP benchmark.</summary>
public static class ArithmeticCalibration
{
    public static object Run()
    {
        string[] primes = ["2147483647", "2305843009213693951", "170141183460469231731687303715884105727",
            "57896044618658097711785492504343953926634992332820282019728792003956564819949"];
        var rows = new List<object>();
        foreach (var prime in primes)
        {
            var modulus = new PrimeModulus(BigInteger.Parse(prime, CultureInfo.InvariantCulture));
            var conversion = DirectConvertibleContextGenerator.Generate(modulus,
                new(new("arithmetic-calibration"), new("arithmetic-curve"), new("arithmetic-group")),
                new Sha256CounterRandomSource(Encoding.UTF8.GetBytes("pre-pilot-arithmetic-" + prime)));
            var curve = conversion.Weierstrass;
            WeierstrassPoint? increment = null;
            for (var i = 0; i < 4096; i++)
            {
                var x = new FieldElement(i, modulus);
                if (!(x.Pow(3) + curve.A * x + curve.B).TrySquareRoot(out var y)) continue;
                var point = curve.Point(i, y.Value);
                if (conversion.ToEdwards(point).Point is not null && !curve.DoublePoint(point).IsIdentity)
                { increment = point; break; }
            }
            if (increment is null) throw new InvalidDataException("Bounded arithmetic fixture unavailable.");
            var expected = curve.Multiply(increment, 65);
            for (var repeat = -1; repeat < 3; repeat++) // one untimed warm-up per size
            foreach (var backend in new[] { "affine_reference", "jacobian_canonical_readback", "edwards_canonical_readback" })
            {
                var counter = new FieldOperationCounter();
                var jacobian = new JacobianWeierstrassArithmetic(curve, counter);
                var edwards = new ExtendedEdwardsArithmetic(conversion.Edwards, counter);
                var mapped = conversion.ToEdwards(increment).Point!;
                var j = jacobian.FromAffine(increment); var jIncrement = jacobian.Precompute(increment);
                var e = edwards.FromAffine(mapped); var eIncrement = edwards.Precompute(mapped);
                var result = increment;
                counter.Reset();
                var timer = Stopwatch.StartNew();
                for (var i = 0; i < 64; i++)
                    if (backend == "affine_reference") result = curve.Add(result, increment);
                    else if (backend == "jacobian_canonical_readback")
                    { j = jacobian.AddMixed(j, jIncrement); result = jacobian.ToAffine(j); }
                    else { e = edwards.AddMixed(e, eIncrement); result = edwards.ToWeierstrass(e, conversion); }
                timer.Stop();
                if (!result.Equals(expected)) throw new InvalidDataException("Arithmetic calibration parity failed.");
                if (repeat >= 0) rows.Add(new { bits = modulus.Value.GetBitLength(), backend, repeat, steps = 64,
                    elapsed_seconds = timer.Elapsed.TotalSeconds, counted_operations = backend == "affine_reference" ? (FieldOperationCounts?)null : counter.Snapshot(),
                    independently_compared_to_affine_scalar_multiply = true });
            }
        }
        return new { schema_version = "arithmetic-calibration.1", data_role = "calibration", ecdlp_executed = false,
            repetitions = 3, warmups_per_size_and_backend = 1, rows,
            limitations = new[] { "Bounded Stopwatch observations, not a statistically controlled BenchmarkDotNet campaign.",
                "Projective paths are instrumented, affine is not: timings include different counter overheads; no speedup claim.",
                "Normalization is included; no zero-inversion claim.", "No full-walk Montgomery claim; existing field benchmarks remain separate." } };
    }
}
