# ADR 0146 — observed upstream IAM release with retained dependencies

Date: 2026-09-17. Accepted for local integration; no cloud authority.

## Decision

Connect `upstream-iam` to the existing durable CloudFormation transaction.
The pure composer still changes exactly thirteen IAM documents and keeps the
five upstream functions disabled. No direct IAM mutation client is introduced.

Add a reusable read-only inspector of the actual workload-role configuration:
trust documents, permission boundary, complete inline/attached policy lists,
inline documents, and default managed-policy documents. A second metadata read
rejects a default-version flip during inspection. Unknown external policies,
unresolved intrinsics, extra attachments and partial inventories fail closed.
This is NOT a simulation of effective deployment permissions: SCP/session/
resource-policy and operator/deployment authorization gates remain separate.

Use the profile's immutable S3 plan version and full downloaded bytes. Bind all
qualified predecessor function/workflow ARNs to observed CFN physical IDs and
preserve every scientific immutable version. The actual plan's four upstream
task ARNs, images, roles and resource limits must match the captured task state.

CloudFormation may report equivalent updates through changed role references.
Derive a bounded dependent inventory from the existing template: Role for
functions, RoleArn for workflows, TaskRoleArn for tasks and StateMachineRevisionId
for retained workflow versions. Both change-set views must agree. No new code,
trust, schedule or other property is permitted; no delete/replacement-with-delete.
Task/workflow-version replacement is allowed only with both Retain policies.
Post-readback compares new task parameters and workflow configuration to the
old snapshots, verifies qualified identities, and confirms old versions remain
available. Published plan ARNs stay pinned to the retained old task revisions;
the adapter never silently republishes/rebinds a plan.

The raw local API-shape test requires 639 calls for a complete phase, including
four fresh preflights and readback, before credential acquisition/status polls.
Raise the operator session's fixed default call bound from400to1000, retaining
the1000hard maximum and per-error stop. This does not change workload quotas,
worker count, experiment reservations, retries or financial approval. Each
phase must have its own bounded session; exhaustion requires read-only-safe
resume, never replaying an uncertain mutation.

## Verification and remaining scope

See `docs/verification/STEP14B_UPSTREAM_IAM_RELEASE_LOCAL.md`. Local tests first
execute all five predecessor adapters and feed their real local transaction
receipts and simulated readbacks into this adapter. Cloud responses, credentials
and future version numbers remain synthetic, clearly distinct from AWS evidence.

Ten of thirteen phase adapters now exist. Execution cutover, parent cutover and
upstream activation remain, as do the grouped driver, actual effective-permission
gate, immutable plan/capsule/routing publication and full cost/timing review.
No AWS session was opened, no publication or deployment was performed, and no
new user console action is required merely to continue that local work.

## Primary API references checked

IAM can return URL-encoded policy JSON; managed policy inspection requires its
default version. The reader supports decoded/native and encoded documents.
[GetRolePolicy](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetRolePolicy.html),
[GetPolicyVersion](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetPolicyVersion.html).

The dependent-change review checks replacement and retention rather than
treating unchanged template expressions as proof of unchanged physical resources.
[CloudFormation ResourceChange](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html).
