# ADR0039: stable dispatch intent before enabling a sender

2026-09-12. Local-only; this is NOT a completed ECS dispatcher.

epochDispatchIntent derives a bounded canonical descriptor from the reviewed
launch configuration, admission, expected worker identities, reserved slot and
pinned input. It sorts subnet IDs and anchors the deadline to reserved_at rather
than retry time. Retries cannot silently extend runtime or change task definition,
network, input version or image under the same launch token. Task size remains
1vCPU/2GiB and count1. The descriptor is not an AWS RunTask request.

EpochResultStore.pinDispatch is a trusted internal persistence boundary, not an
arbitrary-client launch API. It pins descriptor bytes once, or transactionally
rechecks the same bytes. The transaction checks expected/pinned-input hashes,
current epoch/cancellation, assignment, RESERVED unattached slot with age<=60s,
and watchdog freshness<=90s. It does not increment starts or budget. A changed
descriptor is rejected. Uncertain commit errors propagate; inspectDispatch is
read-only historical recovery, never permission to send after expiry/cancellation.

The existing cloud worker has no epoch mode, and the watchdog must understand
target/root routing before a sender is enabled. No RunTask operation, deployed
handler, worker mode, IAM policy or old-launcher guard is changed here. Future
sender must validate the descriptor, fresh task definition and current gates,
preserve stable ECS clientToken/body, reconcile uncertain task creation and attach
the exact task ARN. State can change after a DB gate; watchdog and worker checks
remain essential. This does not claim atomicity across DynamoDB and ECS.

Local real DB tests exercise an actual reserved target, a synthetic input version
and synthetic network/task-definition identifiers. Lost intent reply is recovered,
same request rechecked, changed request and cancelled root rejected, counters
unchanged. Separate scientific fixture still uses S3 SDK doubles. No cloud proof.
