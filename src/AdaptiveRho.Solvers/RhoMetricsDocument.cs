using System.Text.Json;
using AdaptiveRho.Domain;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Solvers;

public sealed record RhoMetricsDocument(
    string SchemaVersion,
    string ExperimentId,
    string WalkId,
    string ContextId,
    string CurveId,
    string SubgroupId,
    string ConfigurationHash,
    string Fidelity,
    long Steps,
    long GroupOperations,
    int Restarts,
    int InformativeCollisions,
    int UninformativeCollisions,
    string Seed,
    string SolveStatus,
    string? VerifiedDiscreteLog,
    double ElapsedSeconds,
    double StepsPerSecond,
    string ReplaySignature)
{
    private static readonly JsonSerializerOptions SerializerOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        WriteIndented = true,
    };

    public static RhoMetricsDocument Create(
        ExperimentId experimentId, WalkId walkId, WalkConfiguration configuration, RhoSolveResult result)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        ArgumentNullException.ThrowIfNull(result);
        var metrics = result.Metrics;
        return new(
            WalkConfiguration.CurrentSchemaVersion, experimentId.Value, walkId.Value,
            configuration.ContextId.Value, configuration.CurveId.Value, configuration.SubgroupId.Value,
            configuration.ConfigurationHash.Value, "pollard_rho", metrics.Steps, metrics.GroupOperations,
            metrics.Restarts, metrics.InformativeCollisions, metrics.UninformativeCollisions,
            metrics.Seed.ToString(System.Globalization.CultureInfo.InvariantCulture),
            result.Status == RhoSolveStatus.Solved ? "solved" : "retry_limit_reached",
            result.DiscreteLog?.ToString(System.Globalization.CultureInfo.InvariantCulture),
            metrics.ElapsedSeconds, metrics.ElapsedSeconds > 0 ? metrics.Steps / metrics.ElapsedSeconds : 0,
            result.ReplaySignature);
    }

    public string ToJson() => JsonSerializer.Serialize(this, SerializerOptions);
}
