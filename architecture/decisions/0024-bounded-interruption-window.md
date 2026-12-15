# ADR 0024: opt-in interruption validation window

Date: 2026-09-11. Status: local implementation; cloud composition pending.

The first live interruption attempt finished before the safe injection window.
Do not reduce scope validation or repeat probabilistic runs without approval.

Add an optional trusted beforeExecute port to processDelivery. It receives the
claimed fenced lease and cancellation signal after verified input retrieval,
while ordinary heartbeats and the existing worker deadline remain active.
No change to message, artifact, admission or scientific schemas. The production
composition supplies no hook and therefore has no added waiting. COMPLETE replay
bypasses the hook. Pass a frozen copy of the lease, not mutable runner state.

The separate interruption-window helper admits only an exact interruption-smoke
work identity and partition. Only partition0 fence1 waits, for at most120s.
Cancellation rejects promptly; natural expiration throws rather than starting
the original computation. Partition1 and replacement fences2/3 bypass the wait.
No lease rewriting, admission refund, callback token access, or AWS call occurs
inside the helper. Existing leases, timeouts, retry limits and watchdog remain.

This tests recovery of a worker holding work BEFORE scientific computation, not
checkpoint recovery of a partially executed Pollard walk. An automatic retry
after window timeout is not evidence of intentional ECS interruption: the live
driver must still require its durable StopTask acknowledgement and lifecycle
proof. Timing under an overloaded control plane can still be inconclusive.

Before cloud use, compose an explicit smoke-only entrypoint with immutable test
spec/provenance, verify its portable container, and review exact image/task and
injection driver changes. Do not enable via arbitrary queue fields or global
environment toggle. No runtime deploy or new experiment is authorized by this ADR.
Smoke waiting must never contaminate dissertation algorithm timing datasets.

## Durable readiness refinement (2026-09-11)

InterruptionReadiness writes a separate immutable INTERRUPTION#READY#0 record,
not extra mutable flags on the scientific lease. A transaction checks active
matching experiment metadata and RUNNING initial partition0 lease owner/fence1/
expiry, then conditional Put. It cannot publish for a replacement or overwrite
an earlier readiness record. Readiness includes semantic test-spec hash and
120-second bounded end time. The injector must compare the current lease owner,
fence and expiry and retain at least15seconds of window; old readiness is evidence,
not continued authority. Existing lease and serialized scientific schemas stay
unchanged. Readiness private row schema kind is INTERRUPTION_READY_V1.

The optional worker hook receives verified input bytes as a fourth argument.
readyInterruptionHook additionally validates scientific input/spec hashes before
publishing and starts only the remaining window after publication latency.
Runtime manifest interruption_test is the sole opt-in mechanism; its strict
ready-interruption-v1 spec pins work/input/code and hold120s. Ordinary manifests
omit it. Test images refuse non-partition mode. No queue-controlled flag is read.
SIGTERM has a dedicated safe log event tied to the test spec; cancellation alone
does not distinguish operator stop from heartbeat/deadline failure.

Main composition exists locally only, not deployed. Future injector must require
durable readiness and SIGTERM plus StopTask acknowledgement/lifecycle evidence.
Current worker5 consumed driver is deliberately not repurposed to claim this proof.
