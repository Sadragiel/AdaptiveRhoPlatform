using System.Security.Cryptography;

namespace AdaptiveRho.Experiments;

/// <summary>Explicit portable pilot generator, separate from the historical
/// smoke envelope. Trusted host pins settings and imposes process limits.</summary>
public static class PilotGenerationWorker
{
    public static GenerationRunSummary Run(string configurationPath, string workspacePath, string expectedSha256)
    {
        if (!Path.IsPathFullyQualified(configurationPath) || !Path.IsPathFullyQualified(workspacePath))
            throw new InvalidDataException("Absolute materialized task paths required.");
        var workspace = Path.GetFullPath(workspacePath);
        if (!Directory.Exists(workspace) || (File.GetAttributes(workspace) & FileAttributes.ReparsePoint) != 0 ||
            !File.Exists(configurationPath) || new FileInfo(configurationPath).Length > 65536 ||
            (File.GetAttributes(configurationPath) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("Missing, linked or oversized task input.");
        string Hash() => "sha256:" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(configurationPath))).ToLowerInvariant();
        if (Hash() != expectedSha256) throw new InvalidDataException("Pinned pilot settings hash mismatch.");
        var settings = CandidateGenerationSettings.Load(configurationPath);
        if (settings.GeneratorVersion != "pilot-contexts.1" || settings.OutputRoot != "artifacts/pilot/generation" ||
            settings.ContextModeName != "mixed" || settings.FamilyNames is not ["random", "structured"] ||
            !settings.RejectInversePairs || settings.ShortCycleBound != 0)
            throw new InvalidDataException("Not an approved pilot generation profile.");
        foreach (var directory in new[] { "artifacts", "artifacts/pilot" })
        {
            var path = Path.Combine(workspace, directory);
            if (Directory.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("Linked artifact root refused.");
        }
        var output = Path.Combine(workspace, settings.OutputRoot);
        if (Directory.Exists(output) || File.Exists(output)) throw new IOException("Existing generation output requires reconciliation, not rerun.");
        using (var intent = new FileStream(Path.Combine(workspace, "pilot-generation-started"), FileMode.CreateNew, FileAccess.Write, FileShare.None))
        { intent.Write(System.Text.Encoding.ASCII.GetBytes(expectedSha256)); intent.Flush(true); }
        var result = CandidateArtifactGenerator.Run(settings, workspace);
        if (Hash() != expectedSha256) throw new IOException("Pilot settings changed during generation.");
        return result;
    }
}
