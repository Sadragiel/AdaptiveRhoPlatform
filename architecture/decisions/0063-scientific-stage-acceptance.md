# ADR0063: atomic scientific inputs and accepted stage records

2026-09-12. Local implementation only; no new deployment or launch authority.

The v2 accounting store now reserves a scientific attempt and binds its verified
inputs in the same DynamoDB transaction. Ordered accepted predecessor references,
campaign revision/digest, admission identity, shared capacity and absent own-stage
completion are guards. Callback tokens are hashed, never stored in the binding.
An existing attempt returns created=false, including after a lost committed reply;
this is not permission to relaunch it. Raw reserve remains accounting-only.

Result acceptance requires the original input binding, all same-stage attempts
STOPPED with an attached owner, pinned output manifest/image and every file's
version/hash/size. A trusted host validator is mandatory; queue data cannot choose
it. Accepted records are insert-only. Dependency, campaign and binding guards are
checked transactionally after validation, so cancellation during validation wins.
No starts, capacity or monthly reservations are refunded by result acceptance.
After an uncertain acceptance reply, inspect completed; never overwrite a result.

Single-worker acceptance explicitly rejects execution. A future aggregate adapter
must establish the distributed result and all contributing task/epoch identities.
This is not satisfied by an execution file or one STOPPED worker. Consequently
reduction cannot reserve until an execution aggregate is actually accepted.

The local real-artifact replay validates a pinned prior smoke and accepts only
its exact files. It is not a production scientific-validator implementation.
Image identities, object versions and task observations in that harness remain
explicit doubles. Trusted ECS observation, workflow provenance, lease fencing,
dispatch, v2 watchdog routing and production validator wiring remain required.
Do not expose store methods as unauthenticated handlers or deploy them alone.

Evidence: docs/verification/STEP14B_STAGE_ACCEPTANCE_LOCAL.md. Previous v1 paths,
old campaign ledgers and 8/2/3 limits remain unchanged.
