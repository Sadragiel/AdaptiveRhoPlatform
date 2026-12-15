# ADR0124: explicit adaptive worker bootstrap and acknowledged progress

2026-09-16. Local Option A integration; no AWS mutation authority.

Keep run/run-shared and fixed scientific-v2 contracts unchanged. New run-adaptive
accepts a strict, bounded adaptive-worker-assignment.1 snapshot. The existing C#
session validator checks current epoch/profile, attached task, ticket/fence,
logical ownership, deadline and frozen progress bounds. The scientific runner
reuses BoundedPartitionSearch, actual selected configuration and shared DP store.
Snapshot validation is NOT live AWS admission or authentication.

The child sends cumulative AdaptiveWorkerObservation JSON over a bounded private
stdout pipe. One frame is outstanding; stdin ACK pins its exact UTF-8 hash. The
host acknowledges only after awaiting its sink, not upon receiving the frame.
Sink failure, disconnect, deadline or an invalid acknowledgement fails the child;
the final frame is acknowledged before scientific artifacts are emitted. This
enables durable transport without buffering unbounded unsent progress. Periodic
reporting/store/ack overhead is part of worker elapsed time, not pure arithmetic.

The host pins ALL runtime DLL/deps/runtimeconfig files, immutable input bytes and
dispatch identity, limits wall time/output, and checks final counters against the
scientific result. A new adaptive-result.1 envelope binds task, attempt, fence,
plan/profile, input, runtime and final progress. It is not a result acceptance
receipt; the collector must independently validate mathematics and authoritative
STOPPED evidence before closing an epoch.

No metadata value, task ARN or hash supplied by a caller is authentication. Cloud
bootstrap must independently authenticate the task and recheck a funded live
grant before giving this local host its assignment. The progress sink must use
an authenticated, narrowly scoped durable inbox before deployment. Worker access
must not allow writes to GRANT, SESSION, intent or global-capacity records. Those
cloud bindings, packaging and whole-campaign cost remain a separate composed
integration gate; do not expose this host as a public Lambda/API or enable launch.

AWS documents task-role credentials and taskArn audit context, but that does not
establish that a body-provided ARN or an arbitrary IAM condition is authenticated:
https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html
