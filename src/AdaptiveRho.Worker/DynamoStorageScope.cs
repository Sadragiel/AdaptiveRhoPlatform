using System.Text.RegularExpressions;

namespace AdaptiveRho.Worker;

// Storage transport namespace, not a change to mathematical point identity.
// Adaptive experiment IDs depend on selection output and cannot be predeclared
// in IAM. The already validated campaign supplies a fixed IAM leading prefix.
internal static class DynamoStorageScope
{
    public static string Create(string pointScope, string codeRevision, string runtimeHash, string? adaptiveCampaign = null)
    {
        if (codeRevision.Length != 40 || codeRevision.Any(c => !char.IsAsciiHexDigit(c))
            || runtimeHash.Length != 64 || runtimeHash.Any(c => !char.IsAsciiHexDigit(c)))
            throw new InvalidDataException("Invalid DP runtime provenance.");
        var legacy = pointScope + "|dp-shared-14A.1|" + codeRevision + "|" + runtimeHash;
        if (adaptiveCampaign is null) return legacy;
        if (!Regex.IsMatch(adaptiveCampaign, @"\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\z"))
            throw new InvalidDataException("Invalid adaptive DP campaign namespace.");
        return "adaptive-dp-14B.1|" + adaptiveCampaign + "|" + legacy;
    }
}
