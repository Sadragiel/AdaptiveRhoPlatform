using System.Diagnostics;
using System.Numerics;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Solvers;

/// <summary>Correctness oracle that stores every point; not a distributed low-memory implementation.</summary>
public sealed class AllVisitedReferenceSolver
{
    private readonly RAddingWalkKernel _kernel;

    public AllVisitedReferenceSolver(RAddingWalkKernel kernel) =>
        _kernel = kernel ?? throw new ArgumentNullException(nameof(kernel));

    public RhoSolveResult Solve()
    {
        var timer = Stopwatch.StartNew();
        long operations = 0;
        var informative = 0;
        var uninformative = 0;
        var completedRestarts = 0;
        BigInteger? solution = null;

        for (var restart = 0; restart <= _kernel.Configuration.RestartPolicy.MaxRestarts; restart++)
        {
            var state = RAddingPollardRhoSolver.CreateStart(_kernel, restart);
            var visited = new Dictionary<string, WalkState>(StringComparer.Ordinal)
            {
                [PointKey(state)] = state,
            };
            for (var step = 0; step < _kernel.Configuration.RestartPolicy.MaxStepsPerRestart; step++)
            {
                state = _kernel.Advance(state); operations++;
                var key = PointKey(state);
                if (visited.TryGetValue(key, out var previous))
                {
                    if (CollisionResolver.TryResolve(_kernel.Subgroup, _kernel.Target, previous, state, out var recovered))
                    {
                        informative++;
                        solution = recovered;
                    }
                    else uninformative++;
                    break;
                }
                visited.Add(key, state);
            }
            if (solution is not null) break;
            if (restart < _kernel.Configuration.RestartPolicy.MaxRestarts) completedRestarts++;
        }
        timer.Stop();
        var status = solution is null ? RhoSolveStatus.RetryLimitReached : RhoSolveStatus.Solved;
        var metrics = new RhoMetrics(operations, operations, completedRestarts, informative, uninformative,
            timer.Elapsed.TotalSeconds, _kernel.Configuration.ConfigurationHash, _kernel.Configuration.RootSeed);
        return new(status, solution, metrics, RAddingPollardRhoSolver.ReplaySignature(status, solution, metrics));
    }

    private static string PointKey(WalkState state) => state.Point.IsIdentity
        ? "O"
        : $"{state.Point.X.Value}:{state.Point.Y.Value}";
}
