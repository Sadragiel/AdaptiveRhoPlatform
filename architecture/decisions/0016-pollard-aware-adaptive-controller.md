# ADR 0016: Pollard-aware bounded adaptation

- Status: Accepted
- Date: 2026-09-06

## Context

CPU utilization alone cannot distinguish useful Pollard Rho throughput from a
distinguished-point queue or collision store that is being overloaded. Step 10
also showed that elapsed time and host memory are observations rather than
inputs to deterministic result identity.

## Decision

The controller consumes complete, versioned metric windows: steps/s, observed
DP density, DP/s, queue lag, store latency, restart rate, both collision kinds,
managed memory, worker failures/missing workers, and externally estimated cost.
It emits abstract resource commands and has no AWS SDK dependency.

The accepted heuristic requires three samples, a three-sample moving window,
two pressure windows, a cooldown, and one-step bounded changes. Defaults target
queue utilization at or below 0.80, mean store latency at or below 50 ms, and
memory at or below 512 MiB. Expected DP density is `2^-distinguished_bits`;
action occurs only outside `[0.5, 2.0]` times that expectation after hysteresis.
At 80% of the supplied budget the controller scales down; at 95% it emits a
hard stop. These fractions are conservative application guards, not a claim
that AWS Budgets enforces a real-time hard cap.

Every change creates a new execution epoch and experiment identity. Selecting
a different frozen walk configuration additionally changes
`configuration_hash`. Existing trajectories and distinguished points remain in
their old scope and cannot be merged across the boundary. Rollback is explicit
and creates another epoch. Static and disabled policies replay the identical
workload as baselines.

## Consequences

Controller behavior is deterministic over an ordered trace and testable
locally. Runtime adapters may translate commands into local or future AWS
operations, but cannot bypass bounds or epoch transitions. The optional Floyd
fallback is deferred because no defensible expected-value switch criterion has
yet been established.
