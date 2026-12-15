# 0114: bind the finalizer recipient to its reserved dispatch

2026-09-14. Local implementation, no deployment authorization.

The caller and recipient now share a canonical, size-limited request containing
the scientific work envelope, proposed versioned manifest, exact workflow ARN,
initial/resume mode and deadlines. Campaign/grant/function/validator configuration
remains host-owned. The body contains a callback token and MUST NOT be logged.
Only hashes are persisted in dispatch records and returned in the response.

Before application execution, one DynamoDB transaction checks the funded grant
and exact numeric finalizer version, then conditionally marks the exact dispatch
as recipient_claimed. The payload hash, grant, deadline and function must match;
an absent dispatch cannot satisfy the condition. Unknown transaction outcomes
never enter the application. No TTL takeover or automatic retry is introduced.
This fence protects side effects; it does not prevent billing for an invocation
that bypasses the caller. Deployment IAM/trigger restrictions remain required.

The dependency-injected handler connects this fence to the existing remote
validation/acceptance/callback path. Receipt-only recovery receives no validator
invoke capability. Both paths use current campaign/task/ancestry checks already
provided by the finalization implementation. The handler bounds its signal by
stage deadline and Lambda remaining time with a five-second response margin,
clears the timer and sanitizes failures without logging input or SDK messages.
The synchronous SDK sender requires maxAttempts=1, us-east-1, qualified version,
RequestResponse, HTTP 200, no FunctionError and an exact hash-bound response.

Use a local CLI as the validation caller or explicitly budget any cloud caller's
waiting time. This ADR does not silently add a cloud orchestration Lambda.

Remaining: concrete production SDK/store/reader/observer factory, deployed
scope packaging, actual worker-window and price/profile binding, opt-in IaC and
caller permissions, reviewed cloud changes and live acceptance tests. The local
application factory is NOT a deployed or complete production entrypoint.

Verification: npm run build; node --import tsx --test
test/scientific-finalizer-*.test.ts: 14 passed. SDK/store doubles cover success,
recipient replay, unknown write, changed identity, canonical wire validation,
receipt recovery without reinvocation, short host time and response/version
mismatch. These are not live DynamoDB condition or AWS billing proofs.
