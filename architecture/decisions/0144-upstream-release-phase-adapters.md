# ADR0144 — Receipt-driven upstream phase adapters

Date: 2026-09-17. Accepted for LOCAL implementation only.
No new AWS mutation, activation, funding or launch authority.

## Decision

Reuse the common release transaction/transport for five more phases:
validator → finalizer → companion → registered-upstream-hosts → upstream-workflows.
Together with worker-image and disabled-hosts, seven of the thirteen release
phases now have concrete adapters. This is NOT seven of thirteen total Step14B
acceptance criteria; the deployment driver, financial gates and live acceptance
remain separate work.

Each adapter reconstructs its exact target with the existing pure composer,
binds preceding observations to actual CloudFormation physical version IDs,
and re-reads qualified dependencies before mutations. It never predicts the
next Lambda/workflow version. The registered-host profile must also match the
observed validator scope, finalizer pins and qualified companion workflow.

The two-view reviewer permits only the exact changed properties and retained
new Lambda versions. It enumerates workflow-version replacements explicitly,
including when the template's `Ref`/`GetAtt` expression did not change. The
existing base workflows/functions must keep their physical identities; only
the declared retained workflow versions may receive new physical IDs.

Prior immutable-version snapshots are required for every affected function or
workflow. Re-read and compare them before and after deployment, independently
of the new-version readback. Compare both new qualified and latest resources;
check code/configuration and complete workflow definitions, role, logs, tracing
and revision. Return actual observations for the next phase.

Old upstream functions initially retain their saved settings. A changed host
is disabled (`ReservedConcurrentExecutions=0`) in its own phase; after the
registered-host phase all five upstream functions are disabled. Adaptive hosts
remain disabled and their gateway alias stays on the foundation version.
This block never activates the new architecture.

Lambda download URLs are temporary, not immutable release inputs. Strip them
before hashing dependency/retention inputs or returning qualified observations.
Do not persist them or hash them into a supposedly reproducible manifest.

## Verification and boundaries

- End-to-end LOCAL five-phase simulation consumes real previous phase receipts,
  uses deliberately nonconsecutive versions and full saved stack topology.
- Another test consumes the actual previously approved publication inventory,
  source/download bytes, image digest, ZIP VersionIds and validator scope bytes.
  Only publication evidence is real; simulated future version readbacks are
  never presented as deployed AWS resources.
- Lost-write acknowledgements, cold resume, unauthorized changes, retained
  version loss/drift, actual physical identity drift and AccessDenied all stop
  safely or reconcile without a duplicate mutation.
- The only new API on the lazy session's allowlist is read-only
  `stepfunctions:describe-state-machine`. No active IAM policy changes occurred.
  The future effective-permission gate must verify access before using it.
- The six remaining adapters, group driver, final immutable plan/capsule/routing
  registration and full financial/scheduling review are not completed here.

## API references checked

The version-qualified ARN response and eventual-consistency semantics are
documented by [DescribeStateMachine](https://docs.aws.amazon.com/step-functions/latest/apireference/API_DescribeStateMachine.html).
Readback is not a workload execution. A mismatched readback is never accepted
as success or used to start the next phase.

Replacement and `ReplaceAndRetain` / `ReplaceAndDelete` are distinct review
signals in [CloudFormation ResourceChange](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html).
Retain in the template is necessary; the actual old version must still exist.
