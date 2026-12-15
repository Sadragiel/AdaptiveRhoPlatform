# ADR0047: one-attempt epoch sender orchestration

2026-09-12. Internal implementation, not wired into deployed Lambda or CLI.

sendEpochTask combines immutable expectation/input/dispatch, current admission and
slot checks, independently approved definition snapshot verification, canonical
request construction and insert-only send claim. ECS maxAttempts must resolve1;
the caller must provide a standard client without a custom retry strategy and
with bounded transport timeouts. Cloud deployment approval remains external.

After successful claim it rechecks transactional pinDispatch gates and reconstructs
the same request against fresh state/clock before exactly one RunTask call. Claim
loss prevents sending. RunTask exception/failure/ambiguous response signals
reconcile-only without automatic retries, replacement, release or budget refund.
The consumed claim prevents a later invocation from issuing another send.

A successful response ARN is only a hint. attachObservedEpochTask independently
describes the task and verifies shared watchdog provenance before conditional
attachment. Lost attachment/description errors propagate without resending.
The caller may subsequently use reconcileEpochAttachment, which cannot launch.
No cluster health or scientific success follows from attachment.

DB and ECS are not atomic; cancellation can occur after the last check. Independent
watchdog and worker current-state checks remain mandatory. Claim-before-send crash
may strand a reservation intentionally; observation/replacement policy is separate.
The sender is NOT called by a deployed function, and the production image still
needs --epoch-v1 bootstrap/publication/exit wiring and container acceptance.

Unit ECS doubles cover successful send/independent attach, claim loss, send loss,
explicit ECS failure, cancellation/time drift, incorrect definition/retry setting
and foreign task provenance. Real local DB harness races8sender calls with lost
claim reply:1claim commits,0RunTask calls. This is not a live ECS launch proof.
