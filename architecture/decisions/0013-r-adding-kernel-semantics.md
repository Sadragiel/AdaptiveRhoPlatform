# ADR 0013: Deterministic r-adding kernel and collision semantics

- Status: Accepted
- Date: 2026-09-05

## Context

Candidate generation, spectral evaluation, distributed walks, and adaptive
selection all need one unambiguous iteration function. A solver must also
separate ordinary failed candidates from implementation errors: a deterministic
walk can enter a collision whose coefficient equation has zero denominator.

## Decision

Version 1 supports exactly `r=8,16,32,64`. A configuration carries coefficient
pairs, verified increment points, tag-to-increment mapping, root seed,
arithmetic mode, feature flags, and bounded restart policy. Canonical hashing
uses fixed property order and decimal integer strings. `candidate_id` is
transport provenance and is excluded; all execution and iteration parameters
are included.

Tags are calculated from canonical affine Weierstrass points so a configuration
has the same logical transition under affine, Jacobian, and directly mapped
extended-Edwards arithmetic. This boundary normalization is correctness-first;
Step 05 makes no optimized end-to-end throughput claim.

The local solver uses Floyd cycle detection and constant walk-state memory.
Every recovered logarithm is accepted only after checking `kP=Q`. A zero
coefficient denominator or a candidate that fails verification is an
uninformative collision and triggers the versioned restart policy. Restarting
changes the deterministic initial state, never the bound configuration.

The all-visited-point solver is retained only as a small-group correctness
oracle. It is not the final distributed implementation; Step 10 replaces it
with distinguished points.

## Consequences

Identical context/configuration/seed produces identical logical metrics and a
stable replay signature; wall-clock time is explicitly excluded. Some valid
tables still yield only uninformative cycles for a target. That is a measured
candidate outcome, not silently repaired by changing `r` or the transition
function.
