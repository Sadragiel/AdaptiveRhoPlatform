# ADR 0078: scientific watchdog and workflow boundary

Date: 2026-09-13. Watchdog local implementation verified; workflow deployment
boundary approved by user on 2026-09-13. No AWS mutation authorized here.

The shared cluster inventory now has an optional scientific handler routed before
legacy accounting. ScientificCampaignId/ScientificAttemptId/ScientificConfigurationHash
tags select it. Missing handler or invalid provenance prevents a healthy heartbeat.
The mixed adapter rechecks attached ARN before scientific reconciliation; legacy
and epoch handlers remain intact. The deployed Lambda has NOT been rewired.

Scientific reconciliation reads immutable dispatch/input binding without callback
tokens. DescribeTasks must match ARN, cluster, task definition and exact identity
tags. Deadline cancellation is persisted before a durable stop intent and StopTask.
StopTask acknowledgement never releases capacity. Confirmed STOPPED releases it;
lost intent reply prevents StopTask until a later reconciled attempt. The first
stop timestamp survives repeat requests. Unattached/lost-launch attempts still
require a future scoped launch-intent/attachment adapter; do not claim recovery.

Real AWS read-only checks: STS succeeded; dev ControlPlane and ExecutionPlane are
UPDATE_COMPLETE. GetTemplate confirms existing ControlPlane workflow uses schema
1.0.0 and five stages (generation/evaluation/selection/execution/reduction), without
training. Thus a worker-image-only update cannot supply the six-stage v2 workflow.

Approved boundary: add a separate scientific-v2 dev workflow alongside legacy,
rather than rewriting the existing workflow contract. This adds orchestration,
training-stage dispatch and scoped control permissions to the future deployment
scope; it is not limited to the formerly approved ExecutionPlane image update.
The user confirmed this additive approach. Exact resources, IAM, image and change set still require review; neither
this design nor local tests authorize deploy, image push or paid tasks.
