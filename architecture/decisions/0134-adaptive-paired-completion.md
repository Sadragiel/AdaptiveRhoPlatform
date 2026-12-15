# ADR0134: atomic adaptive stage pair and single callback submission

Date: 2026-09-16. Accepted for local implementation only; extends ADR0132/0133.
No publication, deployment, funding, invocation or AWS run authority.

## Decision

Keep adaptive completion separate from the legacy fixed-two aggregate writer.
Consume only the frozen in-process receipt from the read-only semantic finalizer.
Derive reduction with its existing private receipt-brand check, not worker JSON.
Publish two immutable standard outer manifests: execution's single `manifest.json`
contains the adaptive execution report; reduction's single `result.json` contains
the corresponding reduction. Reduction ancestry includes the newly published
execution reference. Every version is read back. Publication alone is not acceptance.

Require a closed, pinned `ADAPTIVE_BINDING` at the scientific parent. It links
parent revision/digest/configuration, adaptive campaign, initial state, grant,
lineage/runtime/validator pins, producer image, token-free work digest, workflow,
deadline and execution environment. The producer image identifies the finalizer
that authored these manifests, not an invented Fargate reduction worker. Worker
image/task identities remain in the execution report. Local fixtures explicitly
use a synthetic image; this is not a deployable producer pin.

There is NO production binding/grant writer in this change. A future authorized
admission transaction must insert binding and funded grant together under the
parent CAS and separately reviewed disjoint full-cost allocation. The grant must
carry `parent_binding_hash`. Never treat the offline unfunded preparation, a
synthetic test grant, or the existing fixed-eight reserve as sufficient funding
for extra adaptive starts/controller/finalizer/workflow operations.

Before acceptance use actual validating parent/session stores. Require no active
parent attempt and no legacy execution/reduction attempt, completed adaptive
session, unchanged parent and session digests, correct enabled binding, funded
uncancelled grant, accepted four-stage ancestry and parent workflow identity.
Re-read proposed objects and require exactly the verified execution bytes and
derived reduction bytes. One DynamoDB transaction checks all these records and
inserts execution result, reduction result and pair receipt together. It never
changes parent state, reservations, capacity, grant or monthly money.

The legacy store's common capacity-increment transaction now requires absence of
`ADAPTIVE_BINDING` for execution/reduction. This covers both reserve APIs and is
reciprocal to future adaptive admission's parent CAS. Without a binding, legacy
behavior remains unchanged; with one, disabled or not, legacy fallback is forbidden.

## Callback and failure semantics

Reuse shared `CALLBACK_INTENT#execution` to exclude multiple submissions. Require
the actual bearer token at this boundary; persist only its input-bound hash.
An acknowledged atomic claim permits one send attempt after a fresh active-state
check. Claim races have one winner. Lost claim ACK, lost send ACK or a process
crash NEVER authorize inspection followed by resending. At-most-once submission
is NOT exactly-once delivery; stranded intents require workflow reconciliation.
Transport must disable SDK retries. AccessDenied immediately propagates, including
when it occurs during read-back after a different transaction failure.

Acceptance itself may reconcile an uncertain write by exact read-back of all three
records; no second write is attempted. A read-only inspection never grants send
permission. Conflict, partial pair, corrupt bytes, cancellation, stale state,
clock regression and enabled SDK write retries fail closed. Partial publication
is retained for read-only reconciliation; there is no blind object overwrite.

The callback is a NEW `14B.adaptive-completion.1` envelope carrying BOTH references.
The future opt-in parent tail must validate both and bypass legacy reduction task
launch. Do not wire this payload into the current legacy callback gate unchanged.

## Evidence / remaining work

30new TypeScript tests,10Python schema tests, real DynamoDB races/lost ACKs,
actual C# terminal-state validation and independent Python23G=Q replay. The saved
worker results are real local artifacts; this turn creates no new worker run.
Money/time/ECS/publication/callback transport and upstream acceptance seeding are
synthetic. Independent Python cross-record audit rejects8corruptions.

See docs/verification/STEP14B_ADAPTIVE_PAIRED_COMPLETION.md. Next: funded admission
and bound completion host/workflow tail, opt-in IaC/one watchdog/full-cost review,
one rebuilt candidate and grouped AWS proposal, then separately authorized live
acceptance. Full14B/pilot readiness is not claimed.
