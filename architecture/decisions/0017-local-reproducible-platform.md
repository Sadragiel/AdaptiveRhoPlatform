# ADR 0017: resumable local experiment platform

Status: accepted

## Context

The cloud execution plane must not become the first environment in which the
complete scientific pipeline is exercised. Experiments need durable identity,
restart behavior, provenance, and bounded resource use before AWS services are
introduced.

## Decision

Use a local, file-backed orchestration adapter for Step 12. Atomic JSON files
provide the metadata boundary, a content-addressed directory provides the
object-store boundary, and the Step 10 durable collision store provides the
collision boundary. The distinguished-point engine retains its bounded channel
as the local queue adapter. These boundaries are intentionally replaceable by
AWS adapters in Steps 13-14.

Each experiment has one immutable configuration and seven ordered stages.
Every completed stage is represented by a verified manifest hash. Resume skips
only stages whose current manifest still matches the recorded hash. A stale
process lock is recoverable; cancellation is observed at stage boundaries.

The pipeline currently executes its scientific processes on the host while
using immutable, resource-limited images as reproducibility evidence and
service packaging. This is recorded honestly as
`host-with-verified-images`; it must not be described as container-native
execution. Docker Compose proves service topology and the control API locally.

## Consequences

- A failed process can resume without recomputing valid stages.
- Results carry source, model, policy, configuration, code, and image identity.
- File adapters are sufficient for a single-machine proof, not concurrent
  multi-host deployment.
- AWS adapters must preserve these contracts rather than alter the domain
  model.
