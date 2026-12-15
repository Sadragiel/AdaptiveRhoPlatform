# ADR 0014: Frozen hierarchical selection policies

- Status: Accepted
- Date: 2026-09-06

## Context

Step 08 established that cheap-only neural ranking is technically deployable
but does not generalize reliably. The selector must retain it as an experimental
policy without allowing it to become unlabelled mathematical authority.

## Decision

Candidate pools cover every allowed `r` and pass hard mathematical validation
before any score is consumed. The neural model creates a deterministic top-K
shortlist and preserves boundary ties. Low-fidelity sampled spectral estimates
cover the full pool; promoted candidates receive higher-fidelity estimates and
optional deterministic probes. The default multi-criteria policy combines
sampled gap, entropy, short-return penalty, arithmetic cost, uncertainty, and
probe behavior with frozen nonnegative weights.

Six named policies are versioned before paired Pollard evaluation: random,
hand-authored, neural-only, sampled oracle, exact oracle, and multi-criteria.
Exact oracle is available only where enumeration is explicitly feasible. Every
policy output retains the original Step 05 configuration hash, a policy hash,
input provenance, and a complete decision trace. Runtime observations are not
part of deterministic hashes.

## Consequences

The system can compare neural behavior honestly while sampled spectral
refinement remains authoritative. Large regimes do not require exact
enumeration. Step 10 and later evaluations must consume frozen policy artifacts
instead of silently changing selection criteria.
