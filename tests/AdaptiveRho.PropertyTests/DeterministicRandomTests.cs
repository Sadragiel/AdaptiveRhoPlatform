using System.Numerics;
using System.Globalization;
using System.Text;
using AdaptiveRho.Domain;

namespace AdaptiveRho.PropertyTests;

public sealed class DeterministicRandomTests
{
    [Fact]
    public void EqualSeedsProduceEqualStreams()
    {
        var seed = Encoding.UTF8.GetBytes("step-02-seed");
        var first = new Sha256CounterRandomSource(seed);
        var second = new Sha256CounterRandomSource(seed);
        var firstBytes = new byte[97];
        var secondBytes = new byte[97];

        first.Fill(firstBytes);
        second.Fill(secondBytes);

        Assert.Equal(firstBytes, secondBytes);
    }

    [Fact]
    public void BoundedSamplesRemainInRange()
    {
        var random = new Sha256CounterRandomSource(Encoding.UTF8.GetBytes("bounded"));
        var limit = BigInteger.Parse(
            "340282366920938463463374607431768211507",
            CultureInfo.InvariantCulture);
        for (var i = 0; i < 256; i++)
        {
            Assert.InRange(random.NextBigInteger(limit), BigInteger.Zero, limit - 1);
        }
    }
}
