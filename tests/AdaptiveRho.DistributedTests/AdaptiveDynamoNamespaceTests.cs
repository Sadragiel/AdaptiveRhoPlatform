using AdaptiveRho.Worker;

namespace AdaptiveRho.DistributedTests;

public class AdaptiveDynamoNamespaceTests
{
    private const string Revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private static readonly string Runtime = new('b', 64);

    [Fact]
    public void LegacyNamespaceIsByteForByteUnchanged()
    {
        Assert.Equal($"experiment|context|curve|group|hash|dp-shared-14A.1|{Revision}|{Runtime}",
            DynamoStorageScope.Create("experiment|context|curve|group|hash", Revision, Runtime));
    }

    [Fact]
    public void CampaignNamespacePrecedesButPreservesEveryMathematicalIdentity()
    {
        var legacy = DynamoStorageScope.Create("as-abc-e1|context|curve|group|hash", Revision, Runtime);
        Assert.Equal("adaptive-dp-14B.1|campaign-A|" + legacy,
            DynamoStorageScope.Create("as-abc-e1|context|curve|group|hash", Revision, Runtime, "campaign-A"));
        Assert.NotEqual(DynamoStorageScope.Create("same", Revision, Runtime, "campaign-A"),
            DynamoStorageScope.Create("same", Revision, Runtime, "campaign-B"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("bad|campaign")]
    [InlineData("bad*campaign")]
    [InlineData("bad?campaign")]
    [InlineData("bad\ncampaign")]
    [InlineData("bad\n")]
    [InlineData("-bad")]
    public void InvalidCampaignCannotEscapeIamPrefix(string value)
        => Assert.Throws<InvalidDataException>(() => DynamoStorageScope.Create("point", Revision, Runtime, value));

    [Fact]
    public void MaximumLengthAndRuntimeProvenanceRemainChecked()
    {
        Assert.Contains(new string('a', 128), DynamoStorageScope.Create("point", Revision, Runtime, new string('a', 128)));
        Assert.Throws<InvalidDataException>(() => DynamoStorageScope.Create("point", Revision, Runtime, new string('a', 129)));
        Assert.Throws<InvalidDataException>(() => DynamoStorageScope.Create("point", "wrong", Runtime, "campaign"));
        Assert.Throws<InvalidDataException>(() => DynamoStorageScope.Create("point", Revision, "wrong", "campaign"));
    }
}
