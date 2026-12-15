# ADR0056: historical callback receipt reconciliation

2026-09-12. Local implementation, not connected to deployed coordinator.

Reconcile the committed decision and pinned object bytes before reading the
send claim. Reconstruct the exact callback output and require claim hashes,
token fingerprint and scoped execution ARN to agree. Search only that execution
using GetExecutionHistory. Accept an untruncated TaskSucceeded event with exact
output, positive integer event ID and timestamp no earlier than claim time.
Limit to100pages and reject repeated page tokens. Missing evidence remains
unproven, not permission to send again. Service errors propagate without success.

inspectEpochCallbackHistory is read-only. reconcileEpochCallback then atomically
writes the matching ACK and updates only the same callback token's delivered
flag. Repeated recovery verifies existing ACK instead of rewriting it. An ACK
write with lost response is recoverable the same way. A rotated token rejects.

This records historical delivery even if the workflow was later cancelled or
failed. It never clears cancellation, restarts workers, changes experiment status,
deletes the send claim or proves that the entire workflow succeeded. Event output
is matched byte-for-byte, deliberately failing closed on transformed output.
The claim and unique decision artifact are assumed immutable. Sender and workflow
routing must prevent another state from reusing the same completion output.

History availability and retention remain external constraints; no matching
event is not proof the callback was never accepted. No automatic claim reclaim
or resend. SDK timeouts and caller execution deadline must bound remote calls.
