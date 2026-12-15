# ADR 0003: One neural candidate scorer

- Status: Accepted
- Date: 2026-09-05

## Context

The historical NM-r/NM-inc direct-generation hypothesis learned noise and did
not provide a reliable generator.

## Decision

Mathematics generates and hard-validates candidates. One neural model ranks
valid candidates using cheap features and labels produced by accepted spectral
evaluators. Top candidates always undergo mathematical refinement and final
Pollard Rho measurement.

## Consequences

The ML package cannot create coefficient tables or bypass validation. Negative
results and out-of-distribution failures remain reportable evidence.
