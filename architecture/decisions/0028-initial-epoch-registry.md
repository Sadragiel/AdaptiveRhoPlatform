# ADR0028: immutable initial epoch-to-admission registry

Status: local implementation and DynamoDB Local validation; not deployed.
Date: 2026-09-12.

The future adaptive host must keep one root admission for campaign-wide accounting
instead of registering a fresh spend allowance for each experiment/epoch ID.
`EpochPlanRegistry` implements the initial immutable binding only. Its transaction:

1. Checks that the existing root ADMISSION is uncancelled, has starts0/active0,
   and matches the plan's work/configuration, reviewed envelope hash and deadline.
2. Conditionally creates `EPOCH_CAMPAIGN#campaign / INITIAL_BINDING`.
3. Conditionally creates `EPOCH_EXPERIMENT#experiment / CAMPAIGN`.

No MONTH row update, new ADMISSION, ECS call, lease assignment or callback occurs.
Both binding rows are insert-only. Repeated writes, even identical, fail; after an
uncertain response the caller reads/reconciles the existing immutable binding.
It must not infer that a failed response means the transaction did not commit.

The internal record version is `14B.initial-epoch-binding.1`. Only allowlisted
work/envelope/rate fields are persisted, never arbitrary input/callback fields.
`inspect` strongly reads and reconstructs the prepared epoch using the original
binding clock, compares identities/partitions/scalars, and does not depend on
DynamoDB map iteration order. This is integrity/recovery inspection, NOT a fresh
launch preflight: rates, watchdog, cancellation, global capacity, month and current
deadline must be checked again before dispatch. The binding hash is not a signature.

The transaction protects initial binding against concurrent reservation or
cancellation. It does not make the old coordinator consume the new plan, lock out
old launch paths after binding, implement epoch transitions, or transfer root
admission authority to a new experiment. Those need one integrated host/launcher/
result path before deployment. Worker IAM must not be expanded implicitly to these
new key prefixes. Existing deployed sources/policies/stacks are unchanged.

Local verification uses real DynamoDB transactions, a disk-backed emulator restart
and a separate Node process. It injects loss of the committed transaction response,
then reconciles the binding and rejects8concurrent duplicate writes without a new
reservation. A synthetic starts/active counter update proves late binding fails
atomically. No ECS/worker exists; retained synthetic counters are not cloud state.
