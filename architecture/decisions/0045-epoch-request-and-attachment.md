# ADR0045: epoch request assembly and attachment recovery

2026-09-12. Local components; no enabled sender or deployment.

epochRunTaskRequest regenerates the canonical descriptor from current inputs and
requires byte equality with the pinned descriptor before constructing an ECS SDK
request. Stable token, sorted subnets, fixed reservation deadline, immutable image
identity and root/target tags preserve watchdog correlation. Count1, Fargate1.4.0,
1vCPU/2GiB, public IP and disabled ECS Exec are explicit. The versioned command
--epoch-v1 remains a future CLI contract; existing production entry point is not
enabled. No metadata URI or task ARN can be injected through these overrides.

This pure builder does not inspect the effective task definition or transactionally
authorize sending. It assumes persisted root identity and expected records supplied
by the trusted host. A future sender must validate the effective immutable task
definition/image/entry point and recheck current transaction gates immediately
before RunTask. Request construction alone must never be treated as authorization.

reconcileEpochAttachment performs no ECS mutation: it uses the attached ARN, or
searches the dedicated cluster by startedBy token, then independently describes
the task and applies the same provenance checks as the watchdog. Root/token must
also match the caller's recovery target. No match, multiple matches, malformed
proof or repeated pagination tokens produce no attachment. Zero results do not
prove a task was never created and never authorize a new launch.

Only conditional ledger attachment is permitted after observation. Lost attachment
reply propagates; replay reads the committed ARN without rewriting. Attachment
does not claim work, declare health, release capacity or refund budget. STOPPED
can be attached but remains reserved until independent watchdog release. Cancelled
or stale task identity may still be recorded; worker current-state checks prevent
work and watchdog handles stopping. The observation/attachment race is not atomic
with ECS; existing slot conditional checks and worker fences remain mandatory.

ListTasks documentation reviewed2026-09-12:
https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ListTasks.html
startedBy is used without additional filters, within the explicit cluster. Its
default inventory need not find stopped tasks; zero results remain inconclusive.
Cluster-wide watchdog STOPPED inventory is the independent fallback for release.

Local tests use ECS doubles and real DynamoDB for attachment loss/recovery. No
actual eventual-consistency or ECS permission claim follows from these tests.
Remaining: sender and durable send guard, effective task-definition review,
production CLI/image integration, replacements/callbacks and approved live tests.
