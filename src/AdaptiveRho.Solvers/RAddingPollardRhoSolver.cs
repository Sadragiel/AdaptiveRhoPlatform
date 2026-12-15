using System.Diagnostics;
using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using AdaptiveRho.Curves;
using AdaptiveRho.Domain;
using AdaptiveRho.Walks;

namespace AdaptiveRho.Solvers;

public enum RhoSolveStatus { Solved, RetryLimitReached }

public sealed record RhoMetrics(
    long Steps,
    long GroupOperations,
    int Restarts,
    int InformativeCollisions,
    int UninformativeCollisions,
    double ElapsedSeconds,
    ConfigurationHash ConfigurationHash,
    ulong Seed);

public sealed record RhoSolveResult(
    RhoSolveStatus Status,
    BigInteger? DiscreteLog,
    RhoMetrics Metrics,
    string ReplaySignature);

public sealed class RAddingPollardRhoSolver
{
    private readonly RAddingWalkKernel _kernel;

    public RAddingPollardRhoSolver(RAddingWalkKernel kernel) =>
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
            var start = CreateStart(_kernel, restart);
            var tortoise = _kernel.Advance(start); operations++;
            var hare = _kernel.Advance(_kernel.Advance(start)); operations += 2;
            for (var round = 0; round < _kernel.Configuration.RestartPolicy.MaxStepsPerRestart; round++)
            {
                if (tortoise.Point.Equals(hare.Point))
                {
                    if (CollisionResolver.TryResolve(_kernel.Subgroup, _kernel.Target, tortoise, hare, out var recovered))
                    {
                        informative++;
                        solution = recovered;
                    }
                    else uninformative++;
                    break;
                }
                tortoise = _kernel.Advance(tortoise); operations++;
                hare = _kernel.Advance(_kernel.Advance(hare)); operations += 2;
            }
            if (solution is not null) break;
            if (restart < _kernel.Configuration.RestartPolicy.MaxRestarts) completedRestarts++;
        }
        timer.Stop();
        var status = solution is null ? RhoSolveStatus.RetryLimitReached : RhoSolveStatus.Solved;
        var metrics = new RhoMetrics(operations, operations, completedRestarts, informative, uninformative,
            timer.Elapsed.TotalSeconds, _kernel.Configuration.ConfigurationHash, _kernel.Configuration.RootSeed);
        return new(status, solution, metrics, ReplaySignature(status, solution, metrics));
    }

    internal static WalkState CreateStart(RAddingWalkKernel kernel, int restart)
    {
        var material = Encoding.UTF8.GetBytes(string.Join('|', kernel.Configuration.SchemaVersion,
            kernel.Configuration.ConfigurationHash.Value, kernel.Configuration.RootSeed.ToString(CultureInfo.InvariantCulture),
            "rho-restart", restart.ToString(CultureInfo.InvariantCulture)));
        var random = new Sha256CounterRandomSource(SHA256.HashData(material));
        var n = kernel.Subgroup.Order.Value;
        var a = random.NextBigInteger(n);
        var b = random.NextBigInteger(n);
        if (a.IsZero && b.IsZero) a = BigInteger.One;
        return kernel.CreateState(a, b);
    }

    internal static string ReplaySignature(RhoSolveStatus status, BigInteger? solution, RhoMetrics metrics)
    {
        var text = string.Join('|', status, solution?.ToString(CultureInfo.InvariantCulture) ?? "none",
            metrics.Steps, metrics.GroupOperations, metrics.Restarts, metrics.InformativeCollisions,
            metrics.UninformativeCollisions, metrics.ConfigurationHash.Value, metrics.Seed);
        return "sha256:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
    }
}

public static class CollisionResolver
{
    public static bool TryResolve(
        PrimeSubgroup subgroup, WeierstrassPoint target, WalkState left, WalkState right,
        out BigInteger discreteLog)
    {
        ArgumentNullException.ThrowIfNull(subgroup);
        var n = subgroup.Order.Value;
        var numerator = Mod(left.A - right.A, n);
        var denominator = Mod(right.B - left.B, n);
        if (denominator.IsZero)
        {
            discreteLog = default;
            return false;
        }
        var candidate = Mod(numerator * BigInteger.ModPow(denominator, n - 2, n), n);
        if (!subgroup.Curve.Multiply(subgroup.Generator, candidate).Equals(target))
        {
            discreteLog = default;
            return false;
        }
        discreteLog = candidate;
        return true;
    }

    private static BigInteger Mod(BigInteger value, BigInteger modulus)
    {
        var result = value % modulus;
        return result.Sign < 0 ? result + modulus : result;
    }
}
