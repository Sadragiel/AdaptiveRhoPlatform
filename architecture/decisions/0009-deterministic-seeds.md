# ADR 0009: Deterministic seed derivation

- Status: Accepted
- Date: 2026-09-05

## Decision

Each experiment stores a root unsigned 64-bit seed as a decimal string.
Component seeds are derived with SHA-256 over a length-prefixed tuple containing
schema version, experiment ID, configuration hash, component name, logical
index, and root seed. The required output bytes are interpreted in a documented
fixed byte order.

No process-global random generator is permitted. Distributed scheduling order
must not change logical random streams.
