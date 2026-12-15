# ADR0121: restartable adaptive campaign session

2026-09-16. Accepted for local implementation under user-selected Option A.

The existing scientific-v2 route remains immutable and fixed-two; it is not
silently upgraded. The adaptive route reuses HeuristicAdaptiveController,
EpochDecisionBridge, BoundedCampaignState and BoundedPartitionSearch. There is
one heuristic implementation, in C#, not a second approximate TypeScript policy.

Controller hysteresis, cooldown, rollback point, metric history, pending decision,
partition ownership/fences, all start reservations and result receipts must be
committed as one versioned session under compare-and-swap. A restart is not a new
budget or an empty controller. Exact command replay is reconciliation; it cannot
dispatch a task a second time. The host persists launch intent before dispatch
and treats an uncertain dispatch as unresolved until actual task evidence exists.

Add opt-in 14B.epoch-plan.2 / 14B.work-plan.2 with up to 16 total starts, retaining
one or two concurrent workers and logical partitions. This is a FORMAT bound,
not an approved cloud allowance. Version1 retains its three-start bound and exact
bytes. No migration of old plans/funded campaigns. New plans need a separately
reviewed whole-campaign envelope including all epochs/replacements/control costs.

Logical partitions define stable walk assignment, not simultaneous task count.
Changing any execution parameter stages a new epoch and prevents old admissions.
Existing tasks drain or are explicitly cancelled; STOPPED and validated outcomes
are required before activation. Aborted epochs are labelled, not called complete.
Counters/reservations never reset across epochs. Successful and failed attempts
remain in provenance. Replacement requires terminal failure AND STOPPED; lease
expiry, missing heartbeat or a stop request alone is insufficient.

Measured windows must be monotonic and scoped to actual epoch/configuration and
execution profile. They are not relabelled as ControllerReplay does for simulation.
Controller decisions are heuristic resource policy, not a proof of optimal worker
count, ML quality, spectral causality or speedup. Synthetic fault/slowdown inputs
in tests must be distinguished from measured solver observations.

Local JSON command processing is side-effect-free. Persistence and task lifecycle
are host responsibilities. Cloud integration must additionally transaction-check
funding, cancellation, independent watchdog and shared global capacity; a local
session snapshot or valid hash alone never grants AWS dispatch authority.

Before cloud changes present a grouped deployment, finance and bounded-test plan.
Do not expand operator permissions, alter existing campaign allowances, reuse a
consumed launch approval, or claim full Step14B acceptance from local tests.

## Implemented local vertical

`14B.local-campaign.2` accompanies epoch-plan.2; version1 remains separate.
The session permits at most four epochs and256 command receipts, <=USD1 worker
suballocation,1..2 workers and at most16 starts in its format. None raises a funded
AWS envelope. Only prevalidated frozen configuration hashes may be proposed; the
trusted creator must supply mathematical validation/provenance, not merely hashes.

AdaptiveSessionStore pins the entire initial session to a separately funded grant,
uses revision+digest CAS, and changes shared global capacity in the same transaction.
There is deliberately no grant writer/monthly debit/launcher in this adapter.
Terminal reconciliation remains possible after cancellation/deadline, but new
admissions require a live grant and a fresh independent watchdog. An uncertain
commit is read back; a replay emits no dispatch effect.

Optional real solver telemetry is cumulative per worker and plan/token/fence bound.
ADR0122 now globally aggregates it locally in opt-in adaptive-session.2; it is
still not sent by the deployed worker. Final counters
are post-drain; concurrent progress snapshots are approximate control observations,
not replacement scientific timings. A failing reporter fails the bounded work.
Cloud telemetry transport, task lifecycle/finalization, watchdog integration and
whole-campaign cost proof remain before any publication/deployment proposal.

Evidence: `docs/verification/STEP14B_ADAPTIVE_IMPLEMENTATION.md`.
