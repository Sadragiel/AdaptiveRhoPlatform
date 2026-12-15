using System.Text.Json;
using System.Xml.Linq;

namespace AdaptiveRho.ArchitectureTests;

public sealed class ArchitectureBoundaryTests
{
    private static readonly string Root = FindRepositoryRoot();

    [Fact]
    public void MathematicalCoreHasOnlyApprovedInwardDependencies()
    {
        var forbidden = new[] { "Amazon.", "AWSSDK", "Onnx", "Storage", "Process", "AspNetCore" };
        var allowed = new Dictionary<string, string[]>
        {
            ["AdaptiveRho.Domain"] = [],
            ["AdaptiveRho.FieldArithmetic"] = [],
            ["AdaptiveRho.Curves"] = ["AdaptiveRho.Domain", "AdaptiveRho.FieldArithmetic"],
            ["AdaptiveRho.Walks"] = ["AdaptiveRho.Domain", "AdaptiveRho.Curves"],
            ["AdaptiveRho.Solvers"] = ["AdaptiveRho.Domain", "AdaptiveRho.Curves", "AdaptiveRho.Walks"],
        };

        foreach (var (project, allowedReferences) in allowed)
        {
            var path = Path.Combine(Root, "src", project, project + ".csproj");
            var text = File.ReadAllText(path);
            Assert.All(forbidden, token => Assert.DoesNotContain(token, text, StringComparison.OrdinalIgnoreCase));

            var actualReferences = XDocument.Load(path)
                .Descendants("ProjectReference")
                .Select(reference => Path.GetFileNameWithoutExtension(reference.Attribute("Include")!.Value))
                .Order(StringComparer.Ordinal)
                .ToArray();
            Assert.Equal(allowedReferences.Order(StringComparer.Ordinal), actualReferences);
        }
    }

    [Fact]
    public void SourceProjectsDoNotReferenceHistoricalAssemblies()
    {
        var sourceRoot = Path.GetFullPath(Path.Combine(Root, "src")) + Path.DirectorySeparatorChar;
        foreach (var path in Directory.EnumerateFiles(Path.Combine(Root, "src"), "*.csproj", SearchOption.AllDirectories))
        {
            var document = XDocument.Load(path);
            foreach (var reference in document.Descendants("ProjectReference"))
            {
                var include = reference.Attribute("Include")?.Value;
                Assert.False(string.IsNullOrWhiteSpace(include), $"ProjectReference without Include in {path}");
                var resolved = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(path)!, include!));
                Assert.StartsWith(sourceRoot, resolved, StringComparison.OrdinalIgnoreCase);
            }

            Assert.DoesNotContain(
                document.Descendants("Reference"),
                reference => (reference.Attribute("Include")?.Value ?? string.Empty)
                    .Contains("WeierstrassCurveTest", StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public void EveryVersionOneSchemaParsesAndHasAConformingExampleShape()
    {
        var schemaDirectory = Path.Combine(Root, "schemas", "v1");
        var exampleDirectory = Path.Combine(Root, "schemas", "examples", "v1");
        var schemas = Directory.GetFiles(schemaDirectory, "*.schema.json");
        Assert.NotEmpty(schemas);
        // Compare the actual contract inventory rather than freezing its count:
        // each new schema requires an example, and stale examples are rejected.
        var expectedExamples = schemas.Select(path => Path.GetFileName(path)
            .Replace(".schema.json", ".example.json", StringComparison.Ordinal)).Order(StringComparer.Ordinal);
        var actualExamples = Directory.GetFiles(exampleDirectory, "*.example.json")
            .Select(Path.GetFileName).Order(StringComparer.Ordinal);
        Assert.Equal(expectedExamples, actualExamples);

        foreach (var schemaPath in schemas)
        {
            using var schema = JsonDocument.Parse(File.ReadAllText(schemaPath));
            var root = schema.RootElement;
            Assert.Equal("https://json-schema.org/draft/2020-12/schema", root.GetProperty("$schema").GetString());
            Assert.Equal("object", root.GetProperty("type").GetString());

            var baseName = Path.GetFileName(schemaPath).Replace(".schema.json", ".example.json", StringComparison.Ordinal);
            var examplePath = Path.Combine(exampleDirectory, baseName);
            Assert.True(File.Exists(examplePath), $"Missing example fixture {baseName}");
            using var example = JsonDocument.Parse(File.ReadAllText(examplePath));

            foreach (var required in root.GetProperty("required").EnumerateArray())
            {
                Assert.True(
                    example.RootElement.TryGetProperty(required.GetString()!, out _),
                    $"{baseName} does not contain required property {required.GetString()}");
            }
        }
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "AdaptiveRhoPlatform.sln")))
            {
                return directory.FullName;
            }
            directory = directory.Parent;
        }
        throw new DirectoryNotFoundException("Could not locate AdaptiveRhoPlatform.sln.");
    }
}
