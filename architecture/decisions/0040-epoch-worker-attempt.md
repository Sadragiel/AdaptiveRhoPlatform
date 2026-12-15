# ADR0040: one-shot epoch worker adapter

2026-09-12. Local-only internal adapter; cloud CLI/entry point remains unchanged.

executeEpochAssignment loads persisted expected scope and dispatch, checks runtime
code/DLL/image, size/partition/deadline, then reloads the pinned input version.
Before computation it atomically creates WORKER_CLAIM under the launch token.
The claim checks the current uncancelled root/epoch/assignment, expected and
dispatch hashes, RESERVED slot with exact attached task ARN and bounded deadline.
Only the winning claim starts a process. Runtime is derived from persisted scope,
and execution/output verification uses the existing scientific handler/verifier.

This claim is insert-only, not an expiring/reclaimable lease. An uncertain claim
response or failed process does not permit restarting under the same token.
Replacement needs separately implemented host policy, confirmed old task STOPPED
and a fresh fenced assignment/start within the original budget. The adapter does
not acknowledge queues, release capacity, publish artifacts, or call callbacks;
existing publisher remains a separate next operation after verified bytes return.

The caller supplies task ARN from trusted task identity discovery; matching the
attached DB ARN is not independent proof of the caller's ECS identity. Production
bootstrap still must implement trusted ECS metadata discovery, watchdog routing,
sender/attachment reconciliation and reviewed task-role permissions before enabling
this path. It is not wired into cloud-worker-main.ts or a deployed image.

Caller runtime is snapshotted; pinned plan determines epoch/partition identity.
Timeout and parent abort cover claim-to-execution; transport calls also require
their existing bounded SDK timeouts. Cancellation after claim is fenced at result
acceptance, while prompt interruption needs watchdog/worker cancellation polling.

Local tests race eight actual DB claims for each of three scientific assignments.
One actual C# process runs per assignment and its output proceeds through existing
publication/acceptance/reconciliation checks. ECS ARN/dispatch rows are synthetic,
S3 remains an SDK double. This is not a deployed end-to-end cloud run.
