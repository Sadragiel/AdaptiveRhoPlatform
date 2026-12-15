# ADR 0019: callback transport, immutable artifacts and fenced stage leases

Status: accepted for local implementation; live integration pending.
Date: 2026-09-09.

## Decision

Keep the deployed Step 13 queue message at schema 1.0.0. Parse only the stage,
experiment and configuration identity; verify outer/inner experiment equality.
Discard arbitrary remaining input at the transport boundary. Callback token
and receipt handle are non-enumerable and must never enter logs or artifacts.
No process command can be selected from the queue payload.

Small artifact transport uses jobs/<stage>/<experiment>/<config hash>/objects/
<content hash>, conditional If-None-Match writes and an explicit S3 VersionId.
Reads verify bounded byte length and SHA-256 before returning data. The initial
16MiB per-object bound is intentional; large dataset sharding is still pending.
These transport references are NOT replacements for scientific manifests with
context, curve, subgroup, model and code provenance.

Stage leases live beside metadata in the existing control table with a distinct
WORK sort key. Every mutation transaction also checks the experiment stage and
configuration hash. Expired RUNNING leases can be taken over only below the
attempt limit; the monotonic fence increments. Heartbeat/completion require the
current owner/fence and unexpired lease. COMPLETE rows cannot be reclaimed.
Uncertain writes are inspected with consistent reads, not blindly repeated.

## Integration obligations still open

Progress note (2026-09-09): ADR 0021 and cloud-worker-runner.ts implement the
single-delivery orchestration below with fake-port regression tests. ADR 0020
and the recorded portable container test cover the explicit workspace entry
point. Neither constitutes full production composition; remaining obligations
below must be read with those newer checkpoints, not as a live-readiness claim.

- A runner must load a validated immutable scientific input manifest from trusted
  metadata, execute allowlisted stage handlers, and enforce envelope/deadlines.
- Durable completion precedes callback and SQS ack. Callback loss/new token on
  retry must replay the saved result, not redo work. No end-to-end replay claimed.
- Heartbeats must renew both lease and SQS visibility plus Step Functions token;
  loss must abort computation and prevent stale completion.
- Existing Step 13 roles do not yet grant metadata transactions or callbacks.
  Cross-stage artifact reads are also restricted. Derive scoped grants with
  finished IaC; do not weaken prefixes or change IAM during 14A.
- Current per-stage lease is not a distributed DP work-partition or collision
  service. Shared mathematical collision verification remains separate work.
- Unit tests inspect real SDK commands with injected clients; they do not prove
  DynamoDB service semantics, SQS delivery, cancellation races or live IAM.
- The existing image's worker expects a repository root not present in the
  published runtime image. A portable execution entry point must be implemented
  and tested before claiming container-native scientific execution.

## Consequence

No existing deployment template is changed by these transports. No default
AWS clients are constructed on import; tests cannot contact AWS unless a real
client is explicitly injected. 14B still requires its own approval and tests.
