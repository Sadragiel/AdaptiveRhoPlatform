# ADR 0137 — One bound adaptive launch and explicit operational cost evidence

Status: implemented locally, not deployed. 2026-09-16.

## Decision

Connect the actual preparation, disarmed admission, immutable runtime registry,
watchdog readiness and controller-start transaction through one trusted launch
coordinator. Keep the C# controller as the only adaptive decision engine.
The SDK host is an explicit new entry point; no existing cloud handler or CDK
default has changed. The parent uses its existing protected callback payload.

Static envelope: one parent/configuration/registration, one adaptive child,
runtime images/versions, selected policy, limits, qualified workflow, financial
and service-evidence hashes. Dynamic upstream object versions and token hashes
are derived from four accepted stages. Never accept an approval/budget/profile
from a worker or workflow event. Never persist its bearer callback token.

The launch host reads a hash-and-version-pinned S3 capsule, verifies its installed
host bundle/runtime hashes, actual account/dev budget response format/freshness,
Lambda size/time allocations, and one-campaign service inventory. Data <=12h
requires a fresh explicit run approval; this code does not grant one. Whole
parent reserve remains; additional child reserve debited once, under existing
combined USD1/internal-month USD4/account USD20 constraints. No silent refunds.

Before funding, describe the exact qualified STANDARD controller definition.
After registration, allow thirteen read-only readiness probes at five-second
intervals (twelve waits). Exceptions, AccessDenied and ambiguous replies are
never retryable readiness responses. No readiness => leave grant disarmed.
An atomic transaction activates that grant and records one start intent while
checking parent, accepted ancestry, initial child, global idle and fresh scoped
watchdog. Recheck immediately before one StartExecution. Unknown claim ACK
means zero sends; unknown start ACK consumes the attempt. No takeover/resend.
This is at-most-one submission, not exactly-once completion or guaranteed liveness.

## Cost correction

Gateway requests per pinned worker start are bounded in transport:
8 readiness + 1 bootstrap + 3 fixed guards + 2 per telemetry sample.
Thus 4 starts/64 samples require 560 calls, not the former 268 minimum.
Attempts count before awaiting credentials/response and are never refunded.
AccessDenied closes that transport. The direct DP-store bound assumes three
lease attempts even when initial RestartLimit is smaller: later epochs can grow.

The service inventory distinguishes SDK/API counts from billable units. Storage,
DynamoDB units, logs, network and initialization are explicit *operational
allocations*, not a hard invoice ceiling. The installed evidence verifier rejects
the old synthetic 128MiB/1s deployment assumptions. Actual prices, deployment
readback and operational allowances must be reviewed before a fresh paid run.

## Consequences / next boundary

Local DB/C# integration and isolated container QA pass. No publication,
deployment, IAM change, funding or AWS launch has occurred. The one credential
check failed locally because SSO expired. Fresh AWS baseline and opt-in IaC
(including one watchdog cutover and alarm continuity) remain, followed by one
grouped change proposal. Do not treat localhost proofs or this ADR as live14B PASS.
