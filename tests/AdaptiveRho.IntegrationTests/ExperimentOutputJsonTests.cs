using System.Text;
using System.Text.Json;
using AdaptiveRho.Experiments;

namespace AdaptiveRho.IntegrationTests;

public class ExperimentOutputJsonTests
{
    private static readonly JsonSerializerOptions LegacyOptions = new()
        { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower, WriteIndented = true };

    [Fact]
    public void PortableFormatUsesFixedLfBytes()
    {
        var bytes = ExperimentOutputJson.Serialize(new { Value = 203, Complete = true }, ExperimentOutputJson.PortableVersion);
        Assert.Equal("{\n  \"value\": 203,\n  \"complete\": true\n}", Encoding.UTF8.GetString(bytes));
        Assert.DoesNotContain((byte)13, bytes);
    }

    [Fact]
    public void EmbeddedStringNewlinesArePreserved()
    {
        const string text = "first\r\nsecond\nthird";
        var bytes = ExperimentOutputJson.Serialize(new { Text = text }, ExperimentOutputJson.PortableVersion);
        using var document = JsonDocument.Parse(bytes);
        Assert.Equal(text, document.RootElement.GetProperty("text").GetString());
    }

    [Fact]
    public void LegacyBytesRemainTheOriginalSerializerBytes()
    {
        var value = new { SomeValue = 203, Nested = new { Ok = true } };
        var original = JsonSerializer.SerializeToUtf8Bytes(value, LegacyOptions);
        Assert.Equal(original, ExperimentOutputJson.Serialize(value, ExperimentOutputJson.LegacyVersion));
        Assert.Equal("step10.1", new DistinguishedPointExperimentSettings().RunnerVersion);
    }

    [Fact]
    public void UnknownOutputVersionIsRejected() => Assert.Throws<NotSupportedException>(() =>
        ExperimentOutputJson.Serialize(new { Value = 1 }, "future"));
}
