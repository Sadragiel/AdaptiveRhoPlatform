# ADR0026: local campaign-wide admission and partition execution

Status: accepted for local implementation only. No cloud migration/authorization.
Date: 2026-09-11. Extends ADR0025 without reinterpreting its persisted artifacts.

`BoundedCampaignState` schema `14B.local-campaign.1` owns the epoch boundary,
append-only start tickets and explicit terminal epoch closures. Logical partitions
are independent of requested concurrency. Every ticket binds token, epoch, plan
hash, logical partition and monotonically increasing per-partition attempt fence.
A repeated token is a reconciliation result, NOT a command to dispatch again.

Admission charges a cumulative per-start upper-bound reserve before dispatch.
Failures and unknown dispatch responses never refund it or reset start counts.
These integer micro-USD amounts are supplied local test/model values, not pricing
estimates, AWS billing, or permission to spend. The existing AWS monthly reserve,
global concurrency, watchdog and approved envelope checks remain authoritative.
Future integration must account for non-compute overhead separately and must not
double-debit the same approved reservation in two ledgers.

Outcome and actual task termination are separate observations. A result does not
release a slot; a stop request or expired lease is not proof of termination.
Replacement of a partition requires both a failed outcome and observed stopped
task. Unknown results remain blocked even after task stop. Late duplicate events
are harmless, conflicting or superseded mutations fail. This is local logical
fencing, not proof of distributed fencing in a running AWS worker.

Pending epoch changes close admission while existing work drains. Epoch closure
must be recorded: all partitions succeeded for `Completed=true`, or an explicit
aborted reason with all admitted work resolved/stopped. Never label a partial
epoch scientifically complete. Activation requires persisted closure and retains
all start/debit history. It also requires enough remaining starts/reserve to admit
the target epoch's whole initial partition set; it does not promise retries.

Important consequence: two complete two-partition epochs need at least four task
starts. The current three-start ceiling must reject that sequence, not reset at
the new experiment ID. No ceiling was raised. A future live matrix must explicitly
choose a bounded partial/aborted epoch scenario or obtain approval for a reviewed
larger total-start envelope. This is not evidence supporting a scientific result.

`LocalCampaignStateStore` is a separate artifact format (`campaign-state.json`),
not a silent upgrade/reset of `epoch-state.json`. It uses exclusive local locking,
revision CAS, checksum, flush and same-directory rename. Monotonic ticket/closure
history and immutable bounds are checked. Stale reducers are not run. On lock or
uncertain-write failure, reopen/reconcile; never retry a dispatch blindly.
Use only a trusted dedicated local directory. Checksums detect accidental
corruption, not adversarial edits. This is not a distributed service, transaction
with an external launcher, generic untrusted reducer API, or disk-failure proof.

`BoundedPartitionSearch` maps admitted logical partitions to the existing real
DP kernel, with one in-process worker per ticket. It validates plan/config/experiment
identity, DP bits, batch size, retry bound and initial deadline. The caller owns
the durable ticket, current snapshot and cancellation/deadline enforcement while
running. TaskAllocation remains an orchestration parameter, not a hidden change
to the mathematical walk. Pending transitions may drain previously admitted work.
Outcome success means the bounded work completed, not necessarily an ECDLP solved.
Scientific solution validation and complete immutable output provenance remain
the host/result verifier's responsibility.

The new result wrapper is local and must not be read as a replacement for deployed
v14A output schemas. AWS coordinator/worker/IAM/images and legacy files unchanged.
Remaining: public versioned TS/C# contract parity; durable cloud campaign-to-work
binding and global admission integration; coordinator/launcher/result wiring;
complete scientific-stage graph and timings; then separately approved live tests.
