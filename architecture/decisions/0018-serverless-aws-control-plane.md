# ADR 0018: serverless, callback-driven AWS control plane

Status: accepted for synthesis; deployment pending

## Context

The local seven-stage platform is accepted, but multi-host execution needs a
durable cloud control plane. The account-wide research ceiling is USD 20/month,
so idle infrastructure and accidental unbounded admission are unacceptable.
AWS must remain an adapter around the scientific contracts rather than become
a dependency of the mathematical domain.

## Decision

Use separate CDK stacks for `dev` and `staging` in `us-east-1`. The control
plane is serverless: IAM-authenticated HTTP API and Lambda for admission and
status, DynamoDB on-demand metadata, S3 artifacts, task-specific SQS queues,
and Standard Step Functions using callback task tokens. No NAT gateway,
always-on container service, database instance, or load balancer is allowed.

Each task class receives its own queue, dead-letter queue, and ECS task role.
The workflow sends work and waits for a callback; Step 14 supplies ephemeral
workers. API admission transactionally reserves the declared experiment cost.
Each environment refuses new work after USD 4 of monthly admitted cost. This
reservation is intentionally conservative and is not a substitute for actual
AWS billing data. A tag-filtered USD 5 notification budget supplements the
existing account-wide USD 20 budget.

S3 artifacts are retained; temporary objects and noncurrent versions expire
after 30 days. Dev metadata and queues are destroyable; staging metadata and
queues are retained. Logs expire after 14 days. Deployments require modern CDK
bootstrap roles with a restricted CloudFormation execution policy. Synthesis
is never deployment authority.

## Consequences

- The idle architecture has no provisioned compute, but stored bytes, PITR,
  logs, requests, and metrics may still incur usage charges.
- A single workflow can remain waiting without holding a worker open.
- IAM and queue boundaries make the five execution stages independently
  replaceable and auditable.
- Dev is the only permitted first deployment. Staging remains synthesized but
  cannot be deployed until dev smoke evidence is accepted.
- Budget notifications are delayed monitoring. The admission ledger is the
  immediate guard, and Step 14 must add a separate compute-runtime guard.

