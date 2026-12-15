# ADR0029: root-bound append-only decision staging

Date: 2026-09-12. Status: implemented and verified locally; not deployed.

EpochDecisionStore adds DECISION_JOURNAL under the existing EPOCH_CAMPAIGN key.
Version14B.decision-store.1 stores canonical history, hash, revision and root ID.
It never trusts cached reducer state. Reads reconstruct the initial registry and
journal, require identical initial bytes/hash and revision equal to event count.
Only decision events are accepted in this version, even if a caller constructs
an otherwise valid activation event with its own matching digest.

Initialization is insert-only. Append snapshots caller input before asynchronous
reads and checks the expected revision/hash. The transaction condition-checks
the immutable binding, root admission identity/envelope/reservation/deadline and
uncancelled status, then replaces only the journal under old revision/hash CAS.
No admission, MONTH, launch slot or active/start counter is changed.
The supplied time must come from a trusted host clock, not a queue message.
These are decision-staging guards, NOT fresh launch admission or billing checks.

After uncertain commit, inspect and compare the recovered decision. Never assume
an exception means rollback. Stale expected tokens fail; explicit reconciliation
with current tokens permits exact replay without another write, including after
expiry/cancellation. A pending decision is not activation. A staged budget-stop
is not an emergency-stop command and does not stop existing ECS tasks.

Integrity hashes are not signatures or protection from a principal authorized to
replace arbitrary database rows. Future IAM and integrated host deployment must
restrict writers. No public queue/handler is wired to this store yet.

Activation is deliberately absent until authoritative task termination, result
closure, root cumulative starts and target capacity can participate in a fenced
transition. Existing v14A coordinator, workers and evidence remain unchanged.
Do not reset counters for the target experiment ID or truncate bounded history.

Verification: STEP14B_DECISION_STORE_LOCAL.md. Real local DynamoDB CAS races and
process/database restart supplement request-shape and corrupt-record unit tests.
