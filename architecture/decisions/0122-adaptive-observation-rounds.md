# ADR0122: atomic adaptive observation rounds

2026-09-16. Accepted for local Option A implementation.

Use opt-in adaptive-session.2 with a frozen telemetry policy and an `observe`
command. Session.1 remains readable and retains its synthetic/manual `metrics`
interface; session.2 rejects that interface. No migration of a funded session.
The existing C# controller remains the only decision implementation.

One observer round supplies bounded worker snapshots plus a TRUSTED host cost
estimate. Task identity, plan, fence, partition, experiment, configuration and
execution profile must match the active session. Generated timestamps are bound
to authenticated worker envelopes by the host; merely receiving an old message
now does not make it fresh. The reducer checks age, future timestamps, monotonic
sequence/time/counters and matching task bindings. A hash is not authentication.
Same-sequence identical samples are duplicates, conflicting ones fail closed.

Persist last-seen snapshots, window baselines, controller memory, cost and decision
in the SAME session CAS. A lost response/restart cannot count an interval twice.
Retain high-water marks for all bounded attempts to reject old-fence/replayed
reports. Baselines are invalidated when the active cohort changes or any owner is
missing/stale/final. No partial interval is silently reported as global throughput.

With a stable complete cohort, sum cumulative counter deltas across workers.
Use the common host observation interval, check each worker's monotonic elapsed
delta against it within the frozen alignment tolerance, and require fresh progress
from every worker. Sum queue capacities/depths and memory; store latency is the
weighted mean (sum duration deltas / sum completed submission deltas). These are
approximate CONTROL observations, not scientific benchmark measurements. Final
post-drain metrics/results remain separate, validated scientific evidence.

Incomplete rounds emit explicitly incomplete health/cost samples. They can trigger
budget/failure safety policy, but never throughput scale-up or density/latency
tuning. A new complete baseline clears comparison history; it does not reset cost,
sequence, start reservations, cooldown or campaign history. Pending transitions
only drain existing work, never change a running trajectory in place.
An attached task that has not sent its first report is warming up, not evidence
of a missing running worker; the independent task-start/campaign deadline must
bound this condition. Only a previously reporting owner can become "missing".

Local runner integration serializes observations and terminal receipts, coalesces
latest progress per attempt, and uses real Task completion as STOPPED evidence.
AWS ingress authentication, durable transport, watchdog inventory, whole-campaign
funding and cloud lifecycle are still required before publication/deployment.
