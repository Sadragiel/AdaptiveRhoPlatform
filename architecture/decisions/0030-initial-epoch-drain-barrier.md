# ADR0030: initial epoch drain barrier before closure

2026-09-12. Local implementation only; no deployed route or cloud mutation.

A zero-active observation is insufficient: the old coordinator can reserve work
after the observer reads it. EpochDrain.begin therefore pins the current pending
decision revision/hash and atomically adds an insert-only epoch_drain marker to
the existing root admission. DurableAdmission.reserve now requires that marker
to be absent both during preparation and in its accounting transaction.
Old admissions without a marker retain their semantics. There is no new debit,
counter reset, cancellation flag or global capacity mutation in begin.

Already reserved tasks may launch under their existing bounded reservation and
finish; the active count remains nonzero until independently confirmed STOPPED.
Do not block their reconciliation or free uncertain reservations merely because
a drain was requested. Unknown/unattached slots require existing reconciliation;
drain inspection must remain inconclusive rather than fabricate termination.
No marker removal/resume API exists yet. This version handles the initial epoch,
not repeated epoch scheduling or actual transition activation.

EpochDrain.inspect reads the persisted marker, root counters and all bounded
launch slots using strongly consistent reads, then rechecks the root. Every
counted slot must be STOPPED, have a token/key/envelope match and scoped task ARN.
Missing, paginated, reserved or inconsistent inventories fail closed. At most
three starts means one bounded query is sufficient; pagination is not ignored.

The result is explicitly an observation with activationAuthorized=false. It is
NOT an atomic closure certificate, ECS DescribeTasks call, successful result,
or authorization to activate. STOPPED rows rely on the existing trusted
reconciler and future restrictive IAM. A future activation transaction must
condition-check source marker, journal, root counts and termination/result rows.
It must preserve cumulative starts and monthly reservation and distinguish
aborted/drained work from scientifically completed partitions.

Deployment constraint: the reservation guard and any marker-writing route must
ship together, with old writers retired. Old deployed binaries do not recognize
the marker. Never write a marker to AWS with only these local changes present.
Deployed worker/coordinator/stacks remain untouched; later deploy needs review.

Proof: local real DynamoDB receives a reservation transaction prepared BEFORE
the drain, AFTER the drain commits. It fails its root condition atomically with
no launch row/global counter/debit. Lost drain response survives database and
process restart. This proves DB fencing, not a live ECS drain.
