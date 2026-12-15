# ADR0046: reviewed definition and one-shot send claim

2026-09-12. Local components, not an enabled sender.

verifyEpochTaskDefinition compares a supplied ECS task-definition snapshot with
an independently reviewed hash and checks the exact ARN, pinned image, ACTIVE
status, Fargate/X86_64/Linux,1vCPU/2GiB, one non-root readonly worker, explicit
node entry point and --epoch-v1 command. Container restarts and privileged mode
are refused. Roles must be within the same account/dedicated prefix; their actual
policies remain a separate deployment-review requirement. The snapshot hash is
order-sensitive JSON, deliberately conservative; it must not be derived from the
unreviewed live response merely to make validation pass.

EpochResultStore.claimDispatch atomically adds insert-only SEND_CLAIM under the
launch token alongside existing current-root/epoch/assignment, RESERVED unattached
slot-age, expected/input/dispatch-hash and watchdog conditions. It requires a
previously pinned intent and a nonelapsed dispatch deadline. It records the SDK
request bytes/hash, definition hash and claim time, without modifying starts,
capacity or budget. The store is trusted internal persistence, not an arbitrary
client launch API; the sender must use the reviewed request builder/verifier.

A successful claim grants only one attempt to the current caller. An uncertain
claim response means DO NOT SEND. Repeating the claim, even with identical data,
fails. Reading a claim never grants another attempt. A crash after claim but before
RunTask intentionally consumes the attempt and leaves capacity unresolved; no
automatic refund/relaunch. Recovery observes existing tasks and requires a separate
bounded replacement decision if none can be established. This favors safety over
availability and is not an atomic transaction spanning ECS and DynamoDB.

No sender calls these components in production yet. The reviewed hash cannot prove
the image implements the new command; container acceptance and CLI wiring remain
mandatory. SDK maxAttempts1, fresh clock/current checks, one RunTask invocation and
uncertain-response reconciliation must be implemented before enabling the sender.
