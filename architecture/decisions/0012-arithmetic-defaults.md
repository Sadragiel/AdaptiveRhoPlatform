# ADR 0012: Arithmetic defaults remain benchmark-selected and reversible

- Status: Accepted
- Date: 2026-09-05

## Context

Step 04 implements canonical and Montgomery-domain `BigInteger` field
backends, Jacobian short-Weierstrass coordinates, and extended-projective
twisted-Edwards coordinates. An optimization label alone is not evidence that
an implementation is faster on the target runtime and operand sizes.

## Decision

Canonical `BigInteger` is the default field backend. The BigInteger Montgomery
backend remains an explicit experimental variant: in the Step 04 run its
multiplication, squaring, and inversion were slower at every measured size.

For directly convertible contexts the preferred walk implementation is
extended-projective twisted Edwards with precomputed affine increments and
mixed addition. Jacobian mixed addition is the required Weierstrass fallback
and remains selectable; it was slightly faster for the isolated 255-bit fixed
step. Step 05 must record the selected coordinate variant in every run rather
than silently changing it.

Fixed-width limbs are deferred. They become a separate optimization only if an
end-to-end profile shows field arithmetic materially limits experiment
throughput; such work requires a new ADR, parity tests, and repeat benchmarks.

## Consequences

All baselines and the slower Montgomery variant stay available for controlled
comparison. Affine coordinates remain correctness references, not production
walk defaults. One affine conversion is allowed at an external boundary; the
inner walk loop performs no inversions.
