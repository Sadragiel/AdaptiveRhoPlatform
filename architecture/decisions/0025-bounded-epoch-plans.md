# ADR0025: bounded epoch plans and controller decision bridge

Status: accepted for local contract implementation; AWS composition pending.
Date:2026-09-11.

Step11 ControllerDecision intentionally creates a new epoch AND experiment ID
for changes, including WorkerCount. Preserve that identity contract rather than
silently applying a concurrency command to an old unversioned walk.

BoundedEpochPlan v14B.epoch-plan.1 separates logical partitions, requested workers,
hard concurrency ceiling, total start ceiling and deadline. Initial supported
contract is1..2partitions/concurrent workers, at most3starts; these validation
bounds are not cloud launch authorization. Stable modular walk assignment depends
on logical partitions, not scheduling concurrency. The plan hash is computed
from serialized validated fields and excluded from its own serialization.

EpochDecisionBridge accepts the actual Step11 record, validates source identity,
command uniqueness/types, all target parameters and the target execution-profile
hash. Unsupported/forged/stale decisions fail. A pending change prevents admitting
new work in the old epoch. Activation requires terminal old-epoch closure, zero
active reservations/tasks and an unexpired campaign deadline. Existing leases
must drain or be explicitly stopped by a separately authorized orchestration
policy; the reducer neither kills tasks nor declares a partially done epoch
complete. Outputs from old and new experiment IDs remain separate.

Budget-stop prevents new admissions without deleting tasks. Decisions are
sequence/hash-bound; exact replay is idempotent even after activation. Conflicting
same-sequence and lower-sequence decisions are rejected. Hard bounds/deadline
cannot expand on transition. The future campaign admission ledger MUST retain
actual starts/reservations across epochs; a new experiment ID must not reset
spend/start counters. This core does not yet implement that ledger.

LocalEpochStateStore provides a local artifact-only revision CAS adapter with
exclusive file lock, integrity checksum, flushed temporary file and same-directory
rename. Existing state cannot be created again. Stale writers do not execute
their reducer. Lock contention/uncertain writes surface to the caller without
automatic retry; reopen/reconcile before another mutation. Use a dedicated
trusted artifact directory; this is not an untrusted filesystem security boundary,
distributed lock service or guarantee of recovery from storage-device failure.

No v14A artifact, deployed coordinator, work lease, IAM policy or worker image
is changed. New contracts are not yet exposed as a public cross-language wire
schema: that must be specified/tested when TypeScript admission consumes them.
Remaining vertical integration: durable campaign accounting, fenced logical-work
allocation, TS/C# serialization parity, live metrics input, generic coordinator/
worker/result-verifier composition and scientific1vs2execution parity. Do not
claim generalized cloud scheduling from these contract tests.
