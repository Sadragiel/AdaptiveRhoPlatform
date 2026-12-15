# ADR0044: epoch worker task-local identity bootstrap

2026-09-12. Local adapter, not enabled in the cloud CLI or deployed image.

bootstrapEpochWorker obtains the immutable dispatch from the result store and
discovers task identity before invoking the existing one-shot worker adapter.
It accepts no caller-provided task ARN. Discovery compares task-local container
and task metadata, including matching DockerId, unique worker container, manifest
digest, dedicated cluster/account/task ARN, task definition family/revision,
Fargate launch type, running statuses and the approved1vCPU/2048MiB allocation.
Cluster metadata may be an ARN or the exact dedicated short name.

Only http://169.254.170.2/v4/<identifier> and its /task endpoint are read. Native
HTTP ignores proxy variables, does not follow redirects, accepts HTTP200 only,
limits each response to64KiB and each request to5seconds including body transfer.
No credential endpoint is read. Failures are generic and never log metadata.
The metadata URI must ultimately come from ECS_CONTAINER_METADATA_URI_V4 in the
trusted container environment, not a queue payload or user-supplied task identity.

Metadata discovery is not cryptographic attestation against a compromised
container. It assumes trusted ECS endpoint/container setup. The durable claim
independently requires the discovered ARN to have been attached to this exact
reservation and fences current root, epoch, dispatch, input and assignment.
Discovery alone cannot attach, authorize a task launch, debit budget, acknowledge
messages or release capacity. Missing attachment fails; no speculative retry.

AWS documentation checked2026-09-12:

- https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-metadata-endpoint-v4-fargate-response.html
- https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-metadata-endpoint-v4-fargate-examples.html

The native HTTP success/timeout paths still require deployment-environment
validation. Tests inject metadata responses; no live metadata service was read.
The scientific DB harness now passes through bootstrap before racing durable
claims and executing actual C# processes. ECS identities remain synthetic.
Next integrate the immutable sender and safe attachment, then the production
entry point with reviewed environment/IAM/image and separately approved live test.
