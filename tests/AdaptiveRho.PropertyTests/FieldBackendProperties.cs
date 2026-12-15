using System.Numerics;
using System.Text;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class FieldBackendProperties
{
    public static TheoryData<string> Primes => new()
    {
        "2147483647",
        "2305843009213693951",
        "170141183460469231731687303715884105727",
        "57896044618658097711785492504343953926634992332820282019728792003956564819949",
    };

    [Theory]
    [MemberData(nameof(Primes))]
    public void MontgomeryDomainMatchesCanonicalBigInteger(string primeText)
    {
        var prime = BigInteger.Parse(primeText, System.Globalization.CultureInfo.InvariantCulture);
        var modulus = new PrimeModulus(prime);
        var canonical = new CanonicalBigIntegerFieldArithmetic(modulus);
        var montgomery = new MontgomeryBigIntegerFieldArithmetic(modulus);
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes($"step04-field-{primeText.Length}"));

        for (var sample = 0; sample < 128; sample++)
        {
            var rawA = random.NextBigInteger(prime);
            var rawB = random.NextBigInteger(prime);
            var a = canonical.Create(rawA);
            var b = canonical.Create(rawB);
            var am = montgomery.Create(rawA);
            var bm = montgomery.Create(rawB);

            Assert.Equal(canonical.Add(a, b).ToCanonical(), montgomery.Add(am, bm).ToCanonical());
            Assert.Equal(canonical.Subtract(a, b).ToCanonical(), montgomery.Subtract(am, bm).ToCanonical());
            Assert.Equal(canonical.Multiply(a, b).ToCanonical(), montgomery.Multiply(am, bm).ToCanonical());
            Assert.Equal(canonical.Square(a).ToCanonical(), montgomery.Square(am).ToCanonical());
            if (!rawA.IsZero)
            {
                Assert.Equal(canonical.Inverse(a).ToCanonical(), montgomery.Inverse(am).ToCanonical());
            }
        }
    }

    [Fact]
    public void BackendOwnershipAndLogicalCountsAreEnforced()
    {
        var modulus = new PrimeModulus(101);
        var counter = new FieldOperationCounter();
        var backend = new MontgomeryBigIntegerFieldArithmetic(modulus, counter);
        var other = new MontgomeryBigIntegerFieldArithmetic(modulus);
        var a = backend.Create(7);
        var b = backend.Create(9);
        _ = backend.Add(a, b);
        _ = backend.Multiply(a, b);
        _ = backend.Square(a);
        _ = backend.Inverse(a);

        Assert.Equal(new FieldOperationCounts(1, 1, 1, 1, 0), counter.Snapshot());
        Assert.Throws<ArgumentException>(() => backend.Multiply(a, other.Create(9)));
        Assert.Throws<DivideByZeroException>(() => backend.Inverse(backend.Create(0)));
    }
}
