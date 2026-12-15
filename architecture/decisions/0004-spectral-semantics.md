# ADR 0004: Exact, sampled, and multi-fidelity spectral semantics

- Status: Accepted
- Date: 2026-09-05

## Decision

Every spectral result declares its fidelity:

- `exact`: accepted full reduced-state transition construction and solve;
- `sampled`: estimator over a recorded sampling design and seed;
- `multi_fidelity`: staged cheap-to-expensive evaluation with recorded
  promotion rules.

Results from different fidelities are never silently merged. Exact enumeration
is limited to feasible research contexts; larger contexts use bounded sampled
or streaming estimators.
