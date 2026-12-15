# ADR0055: one guarded callback send attempt

2026-09-12. Local adapter implementation, not deployed or wired into coordinator.

Require standard SFN SDK maxAttempts=1; revalidate candidate, committed decision,
and pinned artifact. Capture matching callback token privately, then transactionally
claim EPOCH_CALLBACK_SEND insert-only with current root, metadata, callback and
artifact conditions. Persist output and hashes, not the token. Reinspect fresh
candidate after claim; cancellation or deadline failure prevents the send.

Invoke existing CallbackTransport once. Successful service response is followed
by a transaction writing ACK and marking the matching callback delivered. A lost
send response or lost acknowledgement write is never silently treated as success.
An ambiguous claim response results in zero sends from that invocation; duplicate
claims cannot obtain a second send attempt. No claim expiry/reclaim is provided.

Remaining limits: DynamoDB and Step Functions are not one transaction. Cancellation
after the final read may race the request. A committed claim followed by a crash
before send sacrifices liveness for safety; do not blindly clear or retry it.
Workflow-history reconciliation for uncertain outcomes is required next and is
not implemented by this sender. Standard SDK with bounded request timeouts and no
custom retry middleware is assumed. maxAttempts alone does not control arbitrary
caller middleware. No exactly-once external delivery claim is made.

Do not log command inputs: conditions and SendTaskSuccess necessarily carry the
callback secret. Send errors are redacted. Existing 14A runtime remains unchanged.
