using System.Numerics;
using AdaptiveRho.FieldArithmetic;

namespace AdaptiveRho.PropertyTests;

public sealed class SquareRootProperties
{
    [Theory]
    [InlineData(17)]
    [InlineData(29)]
    [InlineData(101)]
    [InlineData(65537)]
    public void TonelliShanksRecognizesEverySquare(long prime)
    {
        var modulus = new PrimeModulus(prime);
        var sampleLimit = BigInteger.Min(prime, 1024);
        for (var value = BigInteger.Zero; value < sampleLimit; value++)
        {
            var element = new FieldElement(value, modulus);
            var square = element.Square();
            Assert.True(square.TrySquareRoot(out var root));
            Assert.Equal(square, root.Square());
            Assert.True(root.Value <= modulus.Value - root.Value);
        }
    }

    [Fact]
    public void NonResidueHasNoSquareRoot()
    {
        var modulus = new PrimeModulus(17);
        Assert.False(new FieldElement(3, modulus).TrySquareRoot(out _));
    }
}
