# ADR 0006: Local-first ports and adapters

- Status: Accepted
- Date: 2026-09-05

## Decision

Domain, field, curve, walk, and solver layers contain no AWS, UI, storage,
process orchestration, or ONNX dependencies. Outer projects implement ports for
models, queues, persistence, execution, and hosting. The full pipeline must
work locally before an AWS adapter is accepted.

## Consequences

AWS failures cannot change mathematical semantics. Architecture tests enforce
the innermost dependency boundary on every fast-test run.
