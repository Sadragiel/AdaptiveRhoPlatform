# ADR 0079: opt-in six-stage dev workflow

Date: 2026-09-13. Implements user-approved ADR0078 boundary locally.

The ControlPlane accepts `scientificV2: true` (CLI context `-c scientificV2=true`)
only for dev. Default templates remain unchanged. The new construct owns six
SQS queues and six DLQs, a Standard workflow, a gate Lambda, two roles and log
groups. Queues/logs/workflow retained on removal. No event source mapping, ECS
task, schedule, API start grant or automatic execution is introduced.

Begin requires an already admitted, active, zero-attempt v2 campaign and inserts
one immutable workflow-execution binding. A duplicate/lost committed begin reply
cannot authorize a fresh workflow. The gate never registers/debits a campaign.
Each callback is stored only under its stage result, preserving root identity;
a separate read-only gate checks it against the durable accepted stage reference
before the next stage. Messages carry schema2, task token and full ordered
ancestry including training. Callback-only success cannot bypass acceptance.

There are no automatic SFN task retries. The durable campaign ledger owns starts
and retries. Stage waits are900seconds; workflow ceiling7200seconds. These are
orchestration ceilings, NOT relaxed600second compute limits. Failed dispatch or
verification invokes bound campaign cancellation; cancellation failure remains
explicit. Top-level timeout/manual SFN StopExecution still needs the independent
watchdog/control cancellation route; no claim that this alone stops resources.

Roles are separate: gate may read/check v2 campaign/admission records and put v2
campaign records for binding/cancel; workflow may invoke gate and send only its
queues. No compute/S3/worker callback rights granted. Future coordinator/worker
consumers, callback reconciliation and launch intent remain unimplemented here.

Validation: opt-in/off synthesized templates preserve every existing resource
and output exactly. Real local DynamoDB refuses duplicate/foreign workflow IDs.
Build PASS; full infra suite410PASS,0failed/cancelled/skipped,43430.0035ms.
AWS syntax validation was attempted read-only and denied for
states:ValidateStateMachineDefinition. See blocker report; no AWS mutation.
