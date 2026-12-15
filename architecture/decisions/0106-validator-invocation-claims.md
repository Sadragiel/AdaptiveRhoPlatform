# 0106: mandatory durable claim before remote invocation

2026-09-14, local only. Finalization now requires claimInvocation(payloadHash).
It is called immediately before transport after preliminary checks, then state
and deadline are rechecked. Uncertain claim never invokes. No callback/commit on
failure. Production port must bind campaign/stage and approved grant hash.

ValidatorInvocationLedgerV2 transaction checks an existing funded, uncancelled,
matching-hash six-slot grant and inserts a unique stage record. Outcome UNKNOWN
is deliberate even on acknowledged claim: client may crash before/during invoke.
No TTL takeover, refund or retry. One stage key remains consumed regardless of
payload replacement. SDK retries must be disabled. Claim code creates no grant
and cannot independently authorize spending.

Evidence: TypeScript build PASS; seven focused ledger/finalization tests PASS.
DynamoDB is a test double inspecting actual transaction expressions, not live
concurrency proof. No cloud calls or writes. Existing scope/semantic code unchanged.

Remaining financial work: reviewed rate/timeout/memory bound, six-slot grant
creation atomically funded within campaign/month envelope, pinning code/scope/
function to that grant, read-only outcome reconciliation. Missing grant must block
production. This increment does NOT mean budget accounting is complete. Runtime
configuration/package and approved cloud gates also remain. Step14B IN_PROGRESS.
