# ADR 0021: single-delivery lifecycle and durable replay

Status: accepted for local implementation; production composition pending.
Date: 2026-09-09.

The runner composes the transport ports from ADR 0019, without constructing
clients or starting a polling service. It reads identity from the validated
delivery and obtains input through a trusted registry port, never arbitrary
commands or artifact locations in message.input. Only installed stage handlers
are callable. A missing handler fails before transport I/O.

Processing order is claim, heartbeat, verified input, computation, immutable
output, conditional durable completion, Step Functions callback, SQS ack.
Heartbeat renews the fenced lease, queue visibility and callback token. Failure
signals cancellation and prevents subsequent completion. The handler must obey
the signal and terminate its children; this runner cannot kill uncooperative
code. SDK request timeouts and an independent watchdog remain required.

A COMPLETE lease is never recomputed: verify the stored artifact and resend its
reference. This covers lost responses after durable completion, callback and
ack. An uncertain claim is accepted only if a consistent read finds a live lease
with this invocation's owner and a valid fence. Owners must be unique per
invocation, never shared between concurrent deliveries.

No failure acknowledges the message. Diagnostic errors contain fixed stage
labels, not exception bodies, tokens or receipts. Error categories requiring
operator intervention must be reconciled by the future polling/supervision layer.

## Limits, not claims of exactly-once delivery

- Callback already accepted with a subsequently expired token can fail on replay.
  The delivery is retained, not recomputed; terminal workflow reconciliation and
  DLQ handling remain to be implemented. Do not suppress all callback failures.
- Replay validates output integrity but does not independently prove the workflow
  is still waiting. Step Functions rejects invalid tokens; no claim of atomicity
  between DynamoDB, S3, Step Functions and SQS is made.
- Deterministic fake-port tests prove local ordering and injected-failure behavior,
  not AWS transaction semantics or process crash recovery in production.
- Trusted immutable input registry, real scientific handler composition, bounded
  SDK calls, queue polling, shared DP service, durable admission and watchdog
  deployment remain open Step 14A work. No current task role is changed here.
