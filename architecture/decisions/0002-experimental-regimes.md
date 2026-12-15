# ADR 0002: Experimental regimes and non-goals

- Status: Accepted
- Date: 2026-09-05

## Decision

The platform distinguishes correctness, scaling, and arithmetic regimes.
Correctness runs may solve small/research groups. Scaling runs are bounded and
report throughput plus projections. Large-field arithmetic runs benchmark
operations and do not claim an ECDLP solution unless one actually completes.

Cryptographic-size ECDLP solution is not an acceptance criterion. Reduced-tag
spectral gap is treated as an informative proxy, never a universal guarantee
of collision-time improvement.
