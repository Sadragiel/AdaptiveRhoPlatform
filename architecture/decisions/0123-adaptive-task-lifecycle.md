# ADR0123: adaptive task dispatch and independent reconciliation

2026-09-16. Accepted for local implementation, NOT cloud deployment authority.

Keep the current fixed-two scientific-v2 route intact. The adaptive route uses
the validated C# session.2 reducer, the same global capacity row and a separately
funded immutable grant. Every attempt first reserves a slot/cost in the session;
then an insert-only dispatch intent pins task definition, image, code, input,
network, epoch/profile/partition/fence and deadline. A transaction checks the
unchanged session, live grant and independent watchdog before recording intent.
Only the successful NEW intent writer may send one RunTask request. SDK retries
are disabled. A lost intent/write/RunTask/attachment response is uncertainty,
not permission to redispatch or release a reservation. Read-only discovery by
the fixed startedBy token plus complete task provenance can recover attachment.

Task lifecycle is separate from result correctness. A result never frees a slot;
only a matching observed STOPPED does. A STOPPED nonzero exit is a failed attempt.
A zero exit without verified output stays unresolved for mathematical acceptance.
All attempts, fences, pins and failed/aborted epochs remain in the session.
New epoch activation continues to require actual termination and explicit closure.

The independent mixed-cluster watchdog must recognize the adaptive task family
and markers BEFORE legacy routing. Missing adaptive routing/tags, inconsistent
inventory or uncertain observations withhold the health heartbeat. A stop intent
is persisted before StopTask; cancellation/deadline does not refund capacity.
The sender and watchdog share the same provenance validator. Pending decisions
drain tasks; budget/cancellation/deadline request stop. Mere missing progress or
missing ECS history is never STOPPED evidence.

Cloud task-definition IAM, ingress/authentication, worker bootstrap, controller
packaging, publication/collector/finalizer and whole-campaign cost binding must
be composed and reviewed before enabling this route. Local SDK tests/fake tasks
are not AWS runtime evidence. No stack or active IAM policy changes in this ADR.

## Implemented admission and failure distinctions

Dispatch additionally requires `adaptive_launch_enabled=true`, exact runtime hash
and maximum task duration in the immutable funded grant. No writer for a real grant
exists yet. A separate `adaptive_last_success` timestamp and version distinguish a
fully adaptive watchdog pass from a legacy heartbeat; old code cannot refresh it.

The trusted observer can submit `StopCode=TaskFailedToStart` instead of ExitCode
only for an authoritative STOPPED task that has no startedAt, has stoppedAt and
has no container exit evidence. This records a failed attempt, not an invented
process exit. Missing ECS task/exit history remains unresolved. A zero container
exit without a verified result frees task capacity but cannot complete the epoch.

AWS API references consulted for these distinctions:
- https://docs.aws.amazon.com/AmazonECS/latest/developerguide/stopped-task-error-codes.html
- https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ListTasks.html
Discovery uses only startedBy as a filter (cluster is request scope). Missing
results never authorize replay; the independent mixed inventory also sees STOPPED.
