# 0111: explicit scientific-v2 SDK and ledger runtime binding

2026-09-14 local only. Added official @aws-sdk/client-lambda3.1127.0 matching
other SDK clients; package lock updated, install scripts disabled, npm audit0.
No AWS API calls. Existing coordinator-runtime.ts remains unchanged: deployment
of new scientific-v2 composition requires a reviewed route, not implicit legacy
behavior replacement.

Runtime client defaults us-east-1, maxAttempts1,3s connect/650s transport timeout;
caller abort signal propagates. Adapter verifies region/retries and numeric
qualified function ARN before InvokeCommand. Concrete ledger binding fixes
campaign, stage, grant, config, function/code/scope and deadline; exact invocation
payload is held for receipt binding. Uncertain claim consumes local attempt guard.
Receipt-only recovery reads exact durable grant without granting new invocation.
SDK deadline/runtime safety must still be checked against deployment and host
remaining execution time before paid execution.

Build PASS; two focused tests PASS with explicit SDK/ledger doubles (real command
class inspected, no network). Remaining route/admission composition, production
frozen config/rate/runtime verification, and cloud approval gates. No claim that
the new code is attached to the deployed coordinator.14B IN_PROGRESS.
