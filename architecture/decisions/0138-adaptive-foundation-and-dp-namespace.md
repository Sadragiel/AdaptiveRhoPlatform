# ADR0138 — inert identity foundation and campaign-scoped adaptive DP storage

2026-09-17 Europe/Kyiv. Inert foundation approved, deployed and verified01:12Kyiv.
See docs/aws/STEP14B_ADAPTIVE_FOUNDATION_RESULT.md for actual AWS identities and
evidence. Operational cutover/experiments remain separately gated. The baseline
and initial staging rationale below describe the pre-foundation snapshot.

## Actual baseline

Read-only baseline122f4f38 on2026-09-16T20:44Z: ExecutionPlane107 resources,
ControlPlane97, both UPDATE_COMPLETE; ECS RUNNING/PENDING and seven stack-owned
workflows idle. Single enabled watchdog rule with one old ZIP Lambda target;
Errors alarm points to that same function. Snapshot, not an atomic lock.
The separate ECR policy read confirmed only the existing validator Lambda reader.
Read permission and SSO blockers are resolved. No cloud writes in this work.

## Foundation before binding

Registered host profiles need a real worker IAM RoleId, Lambda Function URL
domain and ECS task revision. These are not local configuration guesses.
Publish/deploy an explicitly approved inert foundation, read those identities,
then finish deployment binding using the actual values. Never feed synthetic
fixture identifiers into a live profile. This is a staging dependency, not a
second execution architecture or an additional experiment.

Exactly10 new ExecutionPlane resources: three roles, two log groups, gateway
Lambda/version/alias/URL, one retained ECS task definition. Gateway uses the
existing registered handler but no profile, reserved concurrency0 and log-only
role. The worker role has NO policies; the task execution role can pull only the
existing ECR and write its log. URL is AWS_IAM, no public permission. No schedule,
workflow, ECS service, compute instance, storage bucket, NAT or campaign record.
The old107 resources and all outputs are preserved. Controller/completion/
launch/watchdog wiring and the parent cutover are NOT implemented by this phase.

One separately approved ECR repository-policy statement grants Lambda image
retrieval only for adaptive-rho-dev-adaptive-gateway (unqualified and qualified
ARNs); preserve the existing validator statement. Use the same SourceArn form
already observed working. No identity-policy expansion for the operator,
deployment or CloudFormation role is implied. If preflight needs additional
rights, stop with exact actions rather than quietly adding them.

Post-deploy pure validator checks observed version, alias/no traffic splitting,
image platform digest, code entrypoint, concurrency0, empty env, actual RoleId,
empty worker role permissions, task image/resources/runtime, and actual URL.
It does not assume version1. Operational version binding still requires a
separate reviewed stage: no enabling alias/concurrency/schedule under foundation
authority. Do not claim this solves every later immutable-profile dependency.

## DP IAM prerequisite correction

Adaptive experiment IDs are derived from upstream selection and acquire epoch
suffixes. Therefore an as-* IAM prefix would unintentionally cover other adaptive
campaigns. New adaptive-only storage prefix:

    adaptive-dp-14B.1|<validated campaign>|<unchanged mathematical scope>|dp-shared-14A.1|<revision>|<assembly hash>

The actual C# run-adaptive entry passes the validated assignment's campaign to
the transport adapter. Non-adaptive/legacy storage keys are byte-for-byte
unchanged; no data migration or rewrite. Mathematical point identity/validation,
collision checks and the sole C# adaptation algorithm are unchanged.
IAM proposal allows only GetItem/PutItem, exact campaign prefix and exact
revision/assembly suffix; no scan/delete/control-table rights. The inert
foundation does NOT attach even that policy yet. Worker image must be rebuilt;
host code/package is unaffected and reused. Mixed old/new adaptive worker images
within one campaign are forbidden by existing immutable runtime/image bindings.

## Evidence and next gate

206.NET tests PASS. Actual local C# workers/DynamoDB/independent Python equation
check on saved TEST input: two attempts/two accepted results,23G=Q, global0.
Local scope scan proves actual campaign-prefixed DP writes. S3/ECS/auth identities
are fixture ports; not an AWS IAM or cloud scaling test.
Foundation23 targeted tests PASS (including drift, public URL, entrypoint,
foreign campaign, altered alias/image/task and dependency-cycle checks).
Full infrastructure1286 PASS before final one additional entrypoint test; final
targeted23 PASS and TypeScript build PASS. No claim of a full1287-test rerun.

See docs/aws/STEP14B_ADAPTIVE_FOUNDATION_PROPOSAL.md for exact candidate pins,
approval scope and the remaining path. This is NOT full14B or pilot completion.
