# ADR0043: mixed epoch and legacy watchdog inventory

2026-09-12. Local implementation; supersedes ADR0042's pending inventory wiring.

The common watchdog accepts a per-epoch reconciliation callback. Epoch tags, even
partial, or a versioned durable slot route exclusively through that callback.
Without the callback they fail, never falling back to legacy STOPPED release.
Known legacy tasks retain existing handling; unknown unmarked tasks retain the
scoped orphan stop path. Missing identity cannot authorize capacity release.

Duplicate tags and a different returned task ARN reject the observation. Repeated
ECS pagination tokens reject inventory rather than loop indefinitely. Task failures
are aggregated; remaining inventoried tasks are still processed. A heartbeat is
written only when inventory and all task reconciliations succeed. A successful
StopTask request remains only a request, not STOPPED or scientific success.

epochWatchdogTick supplies the independently observing reconcileEpochTask callback.
The Lambda source now constructs both stores over its document client and calls
this wrapper. No deployed function or IAM policy was changed. Existing per-task
provenance validation remains mandatory; inventory routing itself is not proof.

The local restarted DB harness exercises actual attachment and release through the
complete inventory loop with explicit ListTasks/DescribeTasks doubles. A committed
release with lost reply prevents heartbeat; the next tick reads STOPPED, avoids
double decrement and writes one heartbeat. Starts and monthly reserve stay fixed.

Limits: ECS/S3 doubles do not establish live IAM, inventory visibility, timing,
cost or cloud behavior. Scan and DescribeTasks are observations, not a cluster-wide
atomic snapshot. Epoch tasks receive an additional fresh DescribeTasks call; cost
and timing need review before deployment. Trusted worker bootstrap, immutable
RunTask sender/attachment integration, replacement and callback handling remain
separate work. No launch or deployment is authorized by this ADR.
