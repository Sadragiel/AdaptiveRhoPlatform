# ADR 0011: Curve conversion admissibility and fallback

- Status: Accepted
- Date: 2026-09-05

## Context

The dissertation pipeline needs to execute the same ECDLP context in short
Weierstrass and twisted-Edwards arithmetic. Not every short-Weierstrass curve
has a direct birational Montgomery model over its field of definition.

## Decision

A direct conversion is accepted only when the two-torsion polynomial has a
known field root `alpha` and `3*alpha^2 + a` is a nonzero field square. The
square-root choice, parameters, maps, exceptional affine points, and logical
context/curve/subgroup identifiers are retained as one conversion object.

For large fields the caller supplies a validated two-torsion root; exhaustive
root search is deliberately bounded. If direct conversion is unavailable, the
planner returns an explicit isogeny-required, quadratic-twist-required, or
unsupported state. This step does not silently replace the source group with
an isogenous curve or quadratic twist. Such a replacement would require new
curve/subgroup identity, an explicit map, and separate validation.

## Consequences

Controlled performance comparisons use the deterministic direct-convertible
generator. Arbitrary external curves retain a correct Weierstrass fallback.
Affine exceptional points are data-bearing results rather than division errors.
Step 04 may optimize accepted representations but cannot weaken these checks.
