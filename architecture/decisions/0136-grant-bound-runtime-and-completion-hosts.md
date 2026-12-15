# ADR0136: immutable runtime registry and bounded completion hosts

2026-09-16. Accepted for LOCAL implementation. Extends ADR0133-0135;
does not authorize AWS publication, deployment, IAM, funding or launches.

## Runtime binding without mid-pipeline deployment

Upstream versions and callback hashes do not exist before the scientific stages
finish. The trusted admission path freezes the existing ten-file preparation,
completion binding and hash-only work in one content-addressed runtime package.
Versioned S3 transport uses fixed owner/bucket/prefix, AES256, exact byte/hash/
version checks, conditional no-overwrite PUT and bounded reads/calls. A lost PUT
ACK permits exact read reconciliation only, not another write.

The DynamoDB RUNTIME_BINDING record is inserted only under funded DISARMED grant,
initial session, parent digest and admission/binding guards. It cannot activate,
fund again or edit a session. Concurrent writers and lost commit ACK reconcile
only the same immutable descriptor. Consumers recheck real admission/grant pins.
Raw task tokens are never stored in the package, registry or journal.

Versioned Lambda environment profiles fix the parent/campaign, runtime and
function versions independently of runtime-only data. Registered controller and
gateway reuse the existing actual compositions; there is no second controller.
The gateway verifies the AWS_IAM Function URL identity before registry reads.
Only a genuinely absent registry selects pre-adaptive watchdog service. That
path audits durable adaptive sessions and serves existing legacy/scientific
tasks, removing adaptive readiness. Corruption/AccessDenied never means absence.
After registration the single mixed watchdog uses the registered scope; trusted
parent cancellation reaches the C# session and then task stop/reconciliation.

The current registered profile deliberately binds ONE adaptive campaign. It
rejects prepared scopes listing other adaptive campaigns. Do not silently use
this as a concurrent multi-campaign manager. IAM and a later deployment review
must independently restrict all resources and the sole watchdog schedule.

## One completion attempt

Completion validates a separate versioned profile and grant-bound package,
claims one durable ADAPTIVE_COMPLETION_HOST intent, replays the actual semantic
finalization and publishes/accepts both result references, then sends one parent
callback. Four racing invocations produce one owner. Lost host-claim ACK means
zero sends; lost callback ACK never grants a resend. This is at-most-one attempt,
NOT exactly-once delivery. Crashes may strand an intent for read-only diagnosis.

The actual SDK entry has fixed endpoints, isolated temporary credentials,
maxAttempts=1, time/byte/request ceilings and shared AccessDenied poisoning.
Completion cannot launch/stop tasks, fund, change IAM or author worker receipts.
The read-only parent-tail operation checks the accepted pair independently.

The new opt-in controller workflow composition adds one qualified completion
invocation only after a completed tick. Original work is read from the protected
execution input, not echoed through tick outputs or S3. No retries/redrive or
automatic resend; output is allowlisted. Execution-data logging MUST be disabled
in future IaC and IAM must restrict history/input access. The old standalone tick
graph and ten-file prepared inventory remain unchanged; later launch integration
must bind the reviewed composed definition, not mistake the old graph for it.

## Limits and evidence

Shared SDK ceilings: registered controller512, gateway64, watchdog320 (including
registry); watchdog core additionally256; completion512. Per-call caps do NOT
bound the number of Lambda invocations, charged duplicates, stored data lifetime
or total S3 byte volume over a campaign. They are not a proven dollar cap.
Financial approval/activation, full request-volume costing, opt-in IaC and one
complete rebuilt image remain required. No live cloud or pilot readiness claim.
Verification and resume: docs/verification/STEP14B_ADAPTIVE_REGISTERED_HOSTS.md.
