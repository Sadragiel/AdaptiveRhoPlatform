# ADR 0023: real shared DP adapter and durable execution control

Date: 2026-09-09. Status: local implementation accepted in parts; full integration pending.

Final update2026-09-10: local14A acceptance COMPLETE; see STEP-14A.md and newest
STATUS entry. Historical gaps below are superseded for the local bounded smoke.
Live IAM/transport/scale/adaptive-controller/cost validation remains Step14B.
No claim of a deployed or dissertation-validated AWS system is made.

### 2026-09-10 update (supersedes integration details below)

Shared partition cloud entry, coordinator/reducer, atomic prepared admission,
independent stop-only watchdog, global two-task capacity, isolated smoke queue
and workflow, success/failure callback recovery and non-root scratch are now
implemented. Two host processes AND two Linux containers separately prove shared
collisions and restart behavior against real local DynamoDB. Coordinator E2E
uses real leases/registry/DP and explicit S3/ECS/SFN doubles. No live AWS proof.
The old Step13 workflow/queues are not consumed or changed by the new smoke stack.
Safety lifecycle tests distinguish failed callback acknowledgement from terminal
workflow proof, and launch rechecks watchdog health even on a reused reservation.
See newest STATUS checkpoint for exact artifacts. Full policy/14B review and
remaining fault coverage still gate COMPLETE; historical gaps below are retained
as a dated implementation record, not the current status.

User amended 14A to continue autonomously through safe local failures. No AWS
calls or writes, image publication, deployment or cloud experiments are authorized.

## Implemented and verified

- ScientificBundle 14A.1 contains pinned context/policy bytes, experiment and
  configuration identity, baseline code revision and bounded run settings.
  No path or command is accepted from the message. A fixed process adapter
  creates an isolated workspace, verifies inputs and runtime DLL, runs without
  a shell or AWS credential environment, bounds output and kills on deadline.
- Real host computation through processDelivery returned 203. Injected callback
  response loss replayed the persisted output without another process execution.
- DurableAdmission uses DynamoDB transactions for monthly integer-microUSD
  reservations, per-experiment total starts, concurrent slots and one-way cancel.
  Starts and monthly reservations are never refunded. Slot release requires
  confirmed STOPPED and is conditional. A reservation now requires recent
  independent-watchdog health. Synthetic test rates are not production prices.
- BoundedLauncher uses a stable ECS clientToken, validates definition CPU/RAM,
  architecture, image digest and reservation expiry. Unknown launch responses
  retain the slot. Watchdog inventories all pages, stops overdue/orphaned tasks,
  persists stop intent, reports excessive stop grace and never treats StopTask
  acceptance as proof of shutdown. A minute of scheduling lag is now included
  in envelope estimates, with a changed envelope-hash discriminator.
- Worker-only AWS SDK adapter shares DP first-point records via conditional
  writes and consistent reads. It validates scope, record ID, canonical point,
  coefficient range, distinguished predicate and P = aG+bQ before storage.
  CollisionResolver verifies recovered scalars. Storage scope includes schema,
  mathematical identities, baseline revision and all managed DLL hashes.
- Two disjoint even/odd walk partitions in separate OS processes shared a real
  local DynamoDB. A stored proof contains colliding records from opposite walk
  partitions; recovered scalar is 203. Restart replay did not add table rows.
  Per-worker StoredPointCount measures that worker's inserts, not global size;
  distributed arrival-order metrics need separate interpretation from legacy runs.
- Decompression is bounded to 4MiB compressed / 16MiB raw / 4096 records.
  Historical default runner API and single-partition behavior are preserved.
- Standalone non-root Node/.NET image built and executed with network disabled.
  Docker runtime bases are pinned in Dockerfile.execution; publication absent.
- ExecutionPlaneStack synthesizes offline separately from the default CDK app:
  ephemeral 1-vCPU/2GiB task, dedicated SG, no NAT/service/load balancer, bounded
  launcher and minute watchdog with alarm topic. This is not yet approved IaC.

## Explicit integration gaps to close before 14A COMPLETE

The standalone cloud entry currently executes the single-process scientific
handler, not distributed run-shared partitions. Shared CLI tests are real but
not a completed queue-to-distributed-coordinator pipeline. Producer registration,
distributed orchestration/reduction, expired-token and DLQ reconciliation,
adaptive scale integration, fully pinned runtime provenance, writable scratch
volume verification, offline IAM/resource review and exact 14B approval packet
still need completion. No existing Step 13 deployment was changed.

Current step14A inputs reuse accepted train-context fixtures exclusively for
correctness smoke; they are not dissertation evaluation evidence or an unbiased
held-out test. Code revision is the baseline Git commit, not a claim that the
untracked new platform has been committed. DLL/image hashes carry build identity.

IAM transaction grants must use underlying item actions plus ConditionCheckItem:
https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html
The existing Step 13 API policy's TransactWriteItems grant needs separate local
review/correction before real submissions; do not request that invalid action.
