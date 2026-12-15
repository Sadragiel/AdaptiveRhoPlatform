using AdaptiveRho.Domain;

namespace AdaptiveRho.UnitTests;

public sealed class IdentifierTests
{
    [Theory]
    [InlineData("context-001")]
    [InlineData("curve.p256")]
    [InlineData("walk_42")]
    public void GeneralIdentifiersAcceptCanonicalValues(string value)
    {
        Assert.Equal(value, new ContextId(value).Value);
    }

    [Theory]
    [InlineData("")]
    [InlineData("Uppercase")]
    [InlineData("contains space")]
    public void GeneralIdentifiersRejectNonCanonicalValues(string value)
    {
        Assert.ThrowsAny<ArgumentException>(() => new ContextId(value));
    }

    [Fact]
    public void ConfigurationHashRequiresPrefixedLowercaseSha256()
    {
        var value = "sha256:" + new string('a', 64);
        Assert.Equal(value, new ConfigurationHash(value).Value);
        Assert.Throws<ArgumentException>(() => new ConfigurationHash(new string('a', 64)));
    }
}
