# 0113: reserve finalizer slot before calling Lambda

2026-09-14 local only. Caller-side dispatchFinalizerV2 checks funded grant,
configuration, qualified finalizer version, deadline and12-slot profile then
conditionally inserts one FINALIZER_DISPATCH#stage#initial|resume record. Resume
requires initial claim. Unknown claim outcome never invokes. Six stages/two fixed
modes and insert-only keys cap authorized dispatches at12. No TTL takeover/retry.
Finalizer profile now pins the function ARN into budget identity.

Reservation belongs OUTSIDE finalizer: rejecting duplicates inside an already
invoked Lambda cannot bound its billed invocation count. Production IAM/trigger
must prevent bypass, async retries and automatic event redelivery invocation.
SDK sender still must use synchronous RequestResponse/maxAttempts1 and verify
response. This is not yet the deployed trigger or recipient-side dispatch proof
validation; opaque payload is host-owned and its hash stored in the record.

Build PASS; nine dispatch/profile/budget/funding tests PASS with SDK doubles.
No AWS operations, deployments or paid calls. Remaining recipient entrypoint,
request/proof route binding, actual worker-window checks, runtime/rate config,
IaC and cloud gates.14B IN_PROGRESS.
