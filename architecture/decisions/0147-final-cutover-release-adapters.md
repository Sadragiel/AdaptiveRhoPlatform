# ADR0147 — final cutover adapters behind explicit activation gates

Date: 2026-09-18. Scope: LOCAL implementation only.

## Decision

Implement execution-cutover, parent-cutover and upstream-activation using the
existing durable CloudFormation/S3 transaction. Do not introduce a parallel
deployment mechanism, direct IAM edits, invocation/start APIs or hidden retries.
Three effects remain distinct even within a future grouped approval:

1. Execution cutover adds scoped operational role documents, changes bounded
   concurrency and the gateway alias, disables the old watchdog, and retargets
   the existing one-minute schedule/alarm to the qualified new watchdog.
2. Parent cutover modifies only the whole reviewed parent state-machine graph
   and its invocation policy. The four upstream scientific stages remain;
   adaptive launch/completion replace legacy execution/reduction dispatch.
3. Upstream activation changes only five reserved-concurrency values from0to1.

Execution cutover WILL cause scheduled watchdog invocations. It is not an inert
deployment and must never be presented as a no-invocation approval. It has a
mandatory fresh readiness port covering finance, quiescence/pending reservations
and explicit scheduled-invocation authority. There is no production default.
Final phases likewise require fresh opposite-plane/financial/authority proof.
Those ports still need the production grouped driver's implementation; synthetic
test proofs must never be substituted for that work.

## Readback and scope

- Preserve and re-read old immutable function/workflow versions and pinned
  ACTIVE task revisions. Equivalent task replacement must retain the old
  revision and preserve complete observed task configuration. Do not silently
  rewrite the published runtime pin to the new revision.
- Check both change-set views and the exact proposed full template. Unknown
  effects, unexpected replacements, duplicate/missing entries and destructive
  retention policies fail closed. Gateway URL replacement is NOT accepted;
  only an equivalent non-replacing update is within this adapter's scope.
- Check current functions/concurrency, workload IAM/trust/attachments, gateway
  role ID, alias weights, original IAM-authenticated URL, watchdog schedule and
  all targets, failure alarm and the new qualified Lambda invocation policy.
- Read the sealed upstream routing item consistently by one exact key. Check
  the entire immutable version-qualified launch-plan body, qualified upstream
  versions, old tasks, current IAM documents and the complete parent graph.
  A valid SEALED routing record is not funding or launch authority.
- Parent IAM readback includes its separately declared inline policy. Resolve
  only explicit supported CFN intrinsics against the physical inventory;
  foreign/unknown Lambda, cluster, SQS or log-group identities are rejected.
- Add only narrowly scoped read APIs to the lazy operator session. This edits
  local client code, not active IAM policies. No new AWS write capability.

## Limitations / consequences

13of13 local phase adapters is NOT a production group driver, effective IAM
authorization proof, complete cost acceptance or Step14B acceptance. Existing
source and runtime packages are not rebuilt or republished by this work.
The test fixtures use real pure composers and observed local transaction
receipts, but merge independent predecessor branches into synthetic topology.
That is explicitly not a substitute for an actual one-journal grouped release.
The next integration block must supply that driver plus genuine readiness,
permissions, immutable publication/routing and service/monthly cost evidence.

API shape references (consulted for readback implementation):

- [EventBridge DescribeRule](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_DescribeRule.html)
- [EventBridge ListTargetsByRule](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_ListTargetsByRule.html)
- [Lambda GetPolicy](https://docs.aws.amazon.com/lambda/latest/api/API_GetPolicy.html)
- [Lambda GetFunctionUrlConfig](https://docs.aws.amazon.com/lambda/latest/api/API_GetFunctionUrlConfig.html)
