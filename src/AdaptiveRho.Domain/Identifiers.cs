using System.Text.RegularExpressions;

namespace AdaptiveRho.Domain;

internal static partial class IdentifierRules
{
    [GeneratedRegex("^[a-z0-9][a-z0-9._-]{0,127}$", RegexOptions.CultureInvariant)]
    private static partial Regex GeneralPattern();

    [GeneratedRegex("^sha256:[0-9a-f]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex HashPattern();

    internal static string General(string value, string parameterName)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(value, parameterName);
        return GeneralPattern().IsMatch(value)
            ? value
            : throw new ArgumentException(
                "Identifier must be 1-128 lowercase ASCII characters and use only letters, digits, '.', '_' or '-'.",
                parameterName);
    }

    internal static string Sha256(string value, string parameterName)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(value, parameterName);
        return HashPattern().IsMatch(value)
            ? value
            : throw new ArgumentException("Configuration hash must use the form sha256:<64 lowercase hex digits>.", parameterName);
    }
}

public readonly record struct ContextId
{
    public ContextId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct CurveId
{
    public CurveId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct SubgroupId
{
    public SubgroupId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct CandidateId
{
    public CandidateId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct ExperimentId
{
    public ExperimentId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct WalkId
{
    public WalkId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct ArtifactId
{
    public ArtifactId(string value) => Value = IdentifierRules.General(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}

public readonly record struct ConfigurationHash
{
    public ConfigurationHash(string value) => Value = IdentifierRules.Sha256(value, nameof(value));
    public string Value { get; }
    public override string ToString() => Value;
}
