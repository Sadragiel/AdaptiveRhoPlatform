using System.Numerics;
using System.Text;
using AdaptiveRho.Domain;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class FieldProperties
{
    public static TheoryData<long> Primes => new() { 3, 5, 17, 101, 65_537, 2_147_483_647 };

    [Theory]
    [MemberData(nameof(Primes))]
    public void FieldLawsHoldAcrossDeterministicSamples(long prime)
    {
        var modulus = new PrimeModulus(prime);
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes($"field-laws-{prime}"));

        for (var sample = 0; sample < 128; sample++)
        {
            var a = new FieldElement(random.NextBigInteger(prime), modulus);
            var b = new FieldElement(random.NextBigInteger(prime), modulus);
            var c = new FieldElement(random.NextBigInteger(prime), modulus);
            var zero = new FieldElement(0, modulus);
            var one = new FieldElement(1, modulus);

            Assert.InRange(a.Value, BigInteger.Zero, modulus.Value - 1);
            Assert.Equal(a, a + zero);
            Assert.Equal(a, a * one);
            Assert.Equal(zero, a + -a);
            Assert.Equal((a + b) + c, a + (b + c));
            Assert.Equal((a * b) * c, a * (b * c));
            Assert.Equal(a * (b + c), a * b + a * c);
            Assert.Equal(a.Square(), a.Pow(2));

            if (!a.IsZero)
            {
                Assert.Equal(one, a * a.Inverse());
            }
        }
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    [InlineData(9)]
    [InlineData(15)]
    [InlineData(341)]
    [InlineData(561)]
    [InlineData(1105)]
    public void CompositeOrNonOddModuliAreRejected(long value)
    {
        Assert.ThrowsAny<ArgumentException>(() => new PrimeModulus(value));
    }

    [Fact]
    public void ValuesAreCanonicalAndFieldOwnershipIsEnforced()
    {
        var field17 = new PrimeModulus(17);
        Assert.Equal(16, new FieldElement(-1, field17).Value);
        Assert.Equal(1, new FieldElement(35, field17).Value);

        var field19 = new PrimeModulus(19);
        Assert.Throws<ArgumentException>(() =>
            _ = new FieldElement(1, field17) + new FieldElement(1, field19));
    }

    [Fact]
    public void DivisionByZeroAndNegativeExponentAreRejected()
    {
        var modulus = new PrimeModulus(17);
        var one = new FieldElement(1, modulus);
        var zero = new FieldElement(0, modulus);
        Assert.Throws<DivideByZeroException>(() => one / zero);
        Assert.Throws<ArgumentOutOfRangeException>(() => one.Pow(-1));
    }
}
