using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AdaptiveRho.Parallel;

/// <summary>Local scheduling contract. It never grants authority to launch AWS tasks.</summary>
public sealed record BoundedEpochPlan(
    string SchemaVersion, string CampaignId, ControllerParameters Parameters,
    int LogicalPartitions, int MaximumConcurrentWorkers, int MaximumTotalStarts,
    long DeadlineUnixSeconds)
{
    public BoundedEpochPlan Validate()
    {
        static bool Id(string value) => value is not null && Regex.IsMatch(value, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");
        if (SchemaVersion is not ("14B.epoch-plan.1" or "14B.epoch-plan.2") || !Id(CampaignId) || Parameters is null ||
            !Id(Parameters.ExperimentId) || !Id(Parameters.EpochId) ||
            !Regex.IsMatch(Parameters.ConfigurationHash ?? "", "^sha256:[a-f0-9]{64}$") ||
            LogicalPartitions is < 1 or > 2 || MaximumConcurrentWorkers is < 1 or > 2 ||
            Parameters.WorkerCount < 1 || Parameters.WorkerCount > MaximumConcurrentWorkers ||
            Parameters.WorkerCount > LogicalPartitions || MaximumTotalStarts < LogicalPartitions ||
            MaximumTotalStarts > (SchemaVersion == "14B.epoch-plan.1" ? 3 : 16) || DeadlineUnixSeconds <= 0 ||
            Parameters.DistinguishedBits is < 1 or > 30 || Parameters.BatchSize is < 1 or > 1024 ||
            Parameters.TaskAllocation is < 1 or > 8 || Parameters.RestartLimit is < 1 or > 32)
            throw new InvalidDataException("Invalid bounded epoch plan.");
        return this;
    }

    [JsonIgnore] public string PlanHash => ControllerIdentity.Hash(JsonSerializer.Serialize(Validate()));

    // Stable logical assignment, independent of runtime worker concurrency.
    public IEnumerable<int> WalkIndices(int partitionIndex, int walkCount)
    {
        Validate();
        if (partitionIndex < 0 || partitionIndex >= LogicalPartitions || walkCount < 0)
            throw new ArgumentOutOfRangeException(nameof(partitionIndex));
        for (long index = partitionIndex; index < walkCount; index += LogicalPartitions) yield return (int)index;
    }
}

public sealed record EpochTransitionIntent(
    string SchemaVersion, string SourcePlanHash, long Sequence, string DecisionHash,
    string ReasonCode, bool StopRequested, BoundedEpochPlan Target);

public static class EpochDecisionBridge
{
    /// <summary>Validate all commands/profile linkage; never trust the requested worker count alone.</summary>
    public static EpochTransitionIntent Prepare(BoundedEpochPlan source, ControllerDecision decision)
    {
        source.Validate();
        var current = source.Parameters;
        if (decision.Sequence < 0 || !Enum.IsDefined(decision.Mode) || string.IsNullOrWhiteSpace(decision.ReasonCode) ||
            decision.SourceEpochId != current.EpochId || decision.SourceConfigurationHash != current.ConfigurationHash ||
            decision.SourceExecutionProfileHash != current.ExecutionProfileHash || decision.Commands is null ||
            decision.Commands.Count == 0 || decision.Commands.Any(c => c is null) ||
            decision.Commands.Select(c => c.Kind).Distinct().Count() != decision.Commands.Count)
            throw new InvalidDataException("Decision is not bound to the current plan.");
        var next = current;
        static int Number(string value) => int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var n)
            ? n : throw new InvalidDataException("Invalid integer command.");
        foreach (var command in decision.Commands)
        {
            if (command is null || !Enum.IsDefined(command.Kind) || string.IsNullOrWhiteSpace(command.ReasonCode))
                throw new InvalidDataException("Invalid command.");
            next = command.Kind switch
            {
                ResourceCommandKind.SetWorkerCount => next with { WorkerCount = Number(command.Value) },
                ResourceCommandKind.SetDistinguishedBits => next with { DistinguishedBits = Number(command.Value) },
                ResourceCommandKind.SetBatchSize => next with { BatchSize = Number(command.Value) },
                ResourceCommandKind.SetTaskAllocation => next with { TaskAllocation = Number(command.Value) },
                ResourceCommandKind.SetRestartLimit => next with { RestartLimit = Number(command.Value) },
                ResourceCommandKind.SelectConfiguration => next with { ConfigurationHash = command.Value },
                ResourceCommandKind.NoOp or ResourceCommandKind.StopForBudget or ResourceCommandKind.Rollback => next,
                _ => throw new InvalidDataException("Unsupported command.")
            };
        }
        if (decision.StopRequested)
        {
            if (decision.RequiresNewEpoch || decision.Commands.Count != 1 || decision.Commands[0].Kind != ResourceCommandKind.StopForBudget)
                throw new InvalidDataException("Invalid stop decision.");
        }
        else if (!decision.RequiresNewEpoch)
        {
            if (decision.Commands.Count != 1 || decision.Commands[0].Kind != ResourceCommandKind.NoOp)
                throw new InvalidDataException("Changes require an epoch boundary.");
        }
        else
        {
            if (decision.Commands.Any(c => c.Kind is ResourceCommandKind.NoOp or ResourceCommandKind.StopForBudget) ||
                decision.TargetEpochId == current.EpochId || next == current)
                throw new InvalidDataException("Invalid epoch transition.");
            next = next with { EpochId = decision.TargetEpochId, ExperimentId = current.ExperimentId + "-" + decision.TargetEpochId };
        }
        if (next.EpochId != decision.TargetEpochId || next.ConfigurationHash != decision.TargetConfigurationHash ||
            next.ExecutionProfileHash != decision.TargetExecutionProfileHash ||
            decision.Commands.Any(c => c.Kind == ResourceCommandKind.Rollback && c.Value != next.ExecutionProfileHash))
            throw new InvalidDataException("Target profile does not match commands.");
        var target = (source with { Parameters = next }).Validate();
        return new("14B.epoch-transition.1", source.PlanHash, decision.Sequence,
            ControllerIdentity.Hash(JsonSerializer.Serialize(decision)), decision.ReasonCode, decision.StopRequested, target);
    }
}

/// <summary>Immutable reducer state, to be persisted with compare-and-swap by a durable adapter.</summary>
public sealed record EpochBoundaryState(BoundedEpochPlan Plan, long LastSequence = -1,
    string? LastDecisionHash = null, EpochTransitionIntent? Pending = null, bool Stopped = false)
{
    public bool MayAdmitWork => !Stopped && Pending is null;

    public EpochBoundaryState Receive(ControllerDecision decision)
    {
        // Replay is compared before source identity: a duplicate can arrive after activation.
        var hash = ControllerIdentity.Hash(JsonSerializer.Serialize(decision));
        if (decision.Sequence == LastSequence && hash == LastDecisionHash) return this;
        if (decision.Sequence <= LastSequence || Stopped || Pending is not null)
            throw new InvalidDataException("Stale, conflicting, stopped or undrained decision.");
        var intent = EpochDecisionBridge.Prepare(Plan, decision);
        var state = this with { LastSequence = decision.Sequence, LastDecisionHash = hash };
        if (decision.StopRequested) return state with { Stopped = true };
        return decision.RequiresNewEpoch ? state with { Pending = intent } : state;
    }

    // Caller must obtain a consistent durable closure snapshot. No counter reset,
    // budget grant, new experiment registration or cross-epoch result merge here.
    public EpochBoundaryState ActivateAfterClosure(bool oldEpochTerminal, int activeReservations,
        int runningTasks, long nowUnixSeconds)
    {
        if (Pending is null || Stopped || !oldEpochTerminal || activeReservations != 0 || runningTasks != 0 ||
            nowUnixSeconds < 0 || nowUnixSeconds >= Plan.DeadlineUnixSeconds)
            throw new InvalidOperationException("Epoch cannot activate without terminal closure before deadline.");
        return this with { Plan = Pending.Target, Pending = null };
    }
}
