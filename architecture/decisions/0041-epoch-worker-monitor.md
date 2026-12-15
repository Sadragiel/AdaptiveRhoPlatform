# ADR0041: read-only cancellation monitor for a claimed worker

2026-09-12. Local-only; independent ECS watchdog integration remains outstanding.

assertWorkerCurrent checks a transactional snapshot of root, slot, claim, dispatch,
expectation, input reference and partition assignment after validating expected
scope. It refuses cancellation, wrong epoch/task/token, STOPPED slot, changed
bindings, absent records or expired dispatch. This is read-only: no heartbeat
renewal, capacity release or lease takeover is implied.

withEpochWorkerMonitor checks before execution, polls after each one-second delay
and checks again before returning output. Each check has a five-second waiting
bound; an error or timeout aborts the supplied execution signal. Existing bounded
process execution kills the child on abort. The monitor cleans up polling on exit.
Underlying SDK calls must still retain transport timeouts; Promise timeout is not
network cancellation. A completed result remains subject to the separate atomic
acceptance transaction: polling is not atomic with process execution/publication.

The current check performs one expected-record read plus a seven-item transactional
read. Account for this overhead in future cloud measurements; no live cost claim.
Cancellation responsiveness is limited by poll interval, read latency/timeout and
process termination latency, not an instantaneous-stop guarantee. This mechanism
does not replace independent ECS watchdog/emergency-stop/reconciliation.

Tests prove read-only guard rejection for cancellation against real local DB and
poll-failure interruption of an actual long-running Node child (~one second in
the local test). Three actual C# computations still pass under the monitor; this
is not a mid-walk C# cancellation or live Fargate stop measurement. Claims remain
insert-only and retained on failure. No cloud bootstrap, route or IAM changes.
