# ADR0088: offline scientific runtime resource fragment

Follow-up2026-09-13: scientific-runtime-preview-v2.ts adds a pure local merge
of19resources into a supplied JSON base. Preserves existing sections/resources,
refuses logical/parameter/literal physical name collisions and macro templates.
Does not resolve intrinsic names or inspect outside-stack resources. No stack
binding/cloud change set is created. Three new tests cover these boundaries.
Previous ECS list permission verified effective; next IAM GetRole permission
blocked on SSO Operator (STEP-14B-RUNTIME-ROLE-READ.md).

2026-09-13. Implementation only; not integrated into a deployed stack.

scientific-runtime-resources-v2.ts describes exactly19 CloudFormation resources:
six stage task roles, one image-pull/logging execution role, six log groups and
six task definitions. It creates no ECS service, network, queue, bucket, workflow
or task. No RunTask, PassRole or StartExecution rights are included.

Each task is X86_64/Linux,1vCPU/2GiB, nonroot65532:65532, read-only root with the
reviewed task-local writable /tmp volume. Stage roles reuse existing campaign/
configuration S3 and control-table scopes; only execution adds campaign/code-
bounded DP GetItem/PutItem. Execution role reads only the existing worker ECR
repository and writes the six exact log groups (retention7days). ECR authentication
requires Resource wildcard, scoped by requested region. Trust is account-bound ECS.

Pin published Linux/AMD64 child manifests, not OCI index hashes, because ECS
metadata ImageID reports the image manifest SHA256. Published indexes remain in
publication evidence; both levels are immutable and were verified separately.
https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-metadata-endpoint-v4-fargate-response.html

No real campaign/configuration is selected by these unit tests. Synthetic account,
v2-runtime-review and synthetic hash are fixtures, NEVER deployment inputs. Exact
campaign binding, live inventory, IAM/change-set review and separate deployment
approval are still required. Stage role names are fixed: subsequent campaign
rebinding must not happen while previous work is active. This fragment is NOT a
general concurrent multi-campaign role design or a completed coordinator.

Verification: npm run build exit0; targeted test3PASS; full npm test457PASS,
0failed/cancelled/skipped,39758.7813ms. Tests check19resource counts, policy sizes,
absence of launch rights, task-to-launch-contract parity, image pins, stage
isolation and rejection of a different assembly inventory.

Read-only cloud preflight: STS DeploymentRole succeeded. ecs:ListTaskDefinitions
denied; all AWS operations stopped. No cloud mutation or live validation occurred.
See plan/blockers/STEP-14B-RUNTIME-INVENTORY-READ.md.
