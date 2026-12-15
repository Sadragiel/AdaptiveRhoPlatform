# ADR 0015: Bounded distinguished-point execution

- Status: Accepted
- Date: 2026-09-06

## Context

The all-visited reference solver grows with every visited state and cannot be
the distributed execution model. Parallel workers also require retry-safe
transport and strict configuration identity boundaries.

## Decision

Independent walks derive their initial coefficient states from the experiment,
configuration hash, walk ID, component name, schema version, and root seed.
Workers retain only their current state and emit versioned distinguished-point
segment endpoints. The distinguished predicate hashes the affine x-coordinate,
which is invariant under negation canonicalization.

Submissions are batched and Brotli-compressed. A collision key contains the
complete experiment/context/curve/subgroup/configuration scope plus the full
canonical point. Records carry deterministic IDs, making delivery retries
idempotent. Same-walk states, transport retries, uninformative collisions, and
informative collisions are distinct outcomes. A logarithm is accepted only
after central verification that `kP=Q`.

The work port uses bounded channels, leases, heartbeats, expiration recovery,
bounded attempts, cancellation, and graceful draining. The store port has both
in-memory and durable append-log adapters. Deterministic bounded work drains
after a solution is found so logical metrics do not depend on wall-clock race
order; elapsed time is a separate observation.

## Consequences

Memory grows with retained distinguished points rather than all walk states.
Different configuration hashes cannot collide. The local ports can later gain
AWS adapters without moving queue, persistence, or SDK concerns into the
mathematical core.
