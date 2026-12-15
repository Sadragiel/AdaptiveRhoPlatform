# ADR0143 — Receipt-driven runtime release transport

Status: accepted for LOCAL implementation, 2026-09-17.
No publication, deployment, IAM, activation, funding or launch authority.

## Decision

Connect the existing release transaction protocol to a concrete CloudFormation /
versioned-S3 transport. Add phase-specific adapters for `worker-image` and
`disabled-hosts`, recomputing the approved pure projections rather than accepting
an arbitrary replacement template. The remaining eleven phase adapters and
group-wide permissions/cost gates are separate, unfinished integration work.

The transport uses durable intent before each mutation; publication uses
`IfNoneMatch:*` and verifies version, checksum and full bytes. Change sets use
deterministic names bound to the plan, version-qualified S3 URLs, existing
parameters and execution role. Both change-set views and the full original
template must match the phase projection. Lost acknowledgements reconcile by
reading the named object/change set; they never resend a write.

`CREATE_PENDING` / `CREATE_IN_PROGRESS` are ordinary pending states, not errors.
A bounded async progress loop waits through them and stack updates without a
new human approval. Exceptions, missing ambiguous objects, expired authority,
out-of-scope changes and AccessDenied do NOT enter this polling loop. Each wait
is at most15s, and a single loop's configured waiting horizon is at most10min.
Each actual API call is separately timeout/call-count bounded.

Runtime readback adopts actual task revisions and Lambda versions from fresh
CloudFormation inventory. It verifies old task retention, immutable old Lambda
versions, the unchanged foundation alias, disabled concurrency and exact host
configuration; it does not infer revision+1. The host phase accepts the prior
ADR0142 decision, preserving6starts/120s and requiring the later six-start bound
launch capsule. Latest/qualified function descriptions are checked separately:
AWS version descriptions differ legitimately from the latest function's one.

## Boundaries

- The lazy AWS session has a fixed API allowlist and zero SDK/CLI retries.
  It cannot invoke Lambda, start ECS/tasks/workflows, delete resources or write
  IAM directly. Only existing CDK publishing/deployment roles are assumed.
- A fresh non-root deployment-role identity, both exact stack templates and
  physical inventories, and all discovered workflow/task idle states are required.
  Incomplete inventory pages fail closed. Unexpected dependent changes stop.
- Effective-permission verification is a mandatory injected group-level
  inspector, not a default boolean. It is NOT implemented by a synthetic test
  permission receipt. Do not create a live entry point until its exact policy
  evidence and all other group gates have been integrated and approved.
- Evidence is redacted before an independent content-addressed durable sink;
  no account IDs, credentials or Lambda download URLs may be persisted.
  Metadata and evidence do not overwrite a mutable "latest" file.
- CloudFormation stack events can report AccessDenied after the execute request
  succeeded; inspect those events and fail without issuing a repair mutation.
- Existing published runtime/image bytes remain the inputs. These tools are
  local release tooling; they do not require another image build/publication.

## Consequences

The first two phases now have testable request-to-readback integration, not only
template composers or mocked `reviewPassed` flags. Tests use historical redacted
templates plus explicitly synthetic service responses. They are NOT live AWS
acceptance, deployment approval, a financial PASS or completion of Step14B.
See `docs/verification/STEP14B_ADAPTIVE_RELEASE_TRANSPORT_LOCAL.md`.
