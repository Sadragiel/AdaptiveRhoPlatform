# 0120 — Bounded cloud launch ingress (ACCEPTED FOR LOCAL IMPLEMENTATION)

Date: 2026-09-15. User accepted separate bounded launch workflow/controller for
local implementation and testing. Publication, deployment, active IAM changes and
AWS invocation require a grouped proposal and separate approval. None performed.

Local implementation and evidence: `docs/aws/STEP14B_BOUNDED_LAUNCH_REVIEW.md`.
Current resource proposal: nine new launch resources (including two managed
policies to avoid IAM size limits), one new dispatcher version, updates to only
dispatcher code/environment and role policy, plus separately reviewed parent
definition/invoke permission. Earlier seven-component estimate omitted the two
managed policies. No observer/finalizer code changes.

## Why a decision is needed

The deployed observation foundation starts no workers. The stage runtime is now
composed locally, but no production caller invokes it. Parent rewiring alone
would leave stage messages queued and waiting for callbacks until timeout.
The previous authority covered exactly the observation 11-resource change set;
it did not authorize a new launch entry point, RunTask/PassRole permissions,
changed dispatcher behavior or parent integration.

The runtime's duplicate/uncertain-response behavior deliberately refuses replay.
Adding an ordinary retrying SQS event source without a reviewed invocation budget
would change that behavior and cost assumptions. Do not implement that as a shortcut.

## Recommended approach for approval

Use a separate STANDARD launch workflow plus a dedicated short-lived controller
Lambda. Keep the worker-start permission out of observer and finalizer roles.
Dispatcher starts the launch workflow only after durable, funded, campaign/stage
admission; observer still owns completion observation. The parent continues to
wait for the existing validated callback, not for the launch response.

- At most one admitted launch workflow for each of six stages; no automatic
  StartExecution retry or redrive. Admission intent must precede billable start.
- Controller invokes the real stage runtime with reviewed immutable settings,
  task-definition/image pins and network/provider from trusted configuration.
  Queue/user input cannot choose these values or grant itself launch authority.
- One worker for ordinary stages; execution requires two distinct partition
  attempts and aggregate publication. Existing eight-start, two-concurrent and
  three-execution-start limits remain unchanged; recovery consumes existing slots.
- No automatically retrying SQS-to-Lambda mapping. Keep existing queues and
  resources intact unless a later exact change-set review explicitly says otherwise.
- Launch orchestration must also arrange bounded execution aggregate collection;
  the observer cannot substitute a single partition report for the aggregate.
- Separate funded controller/launch-workflow allowance must fit existing campaign
  overhead; do not increase USD20/month or the USD1/run / USD4/month admission caps.
  Rates, invocation counts, collector polling and storage/request costs must be
  fully enumerated before any live smoke. No new dollar estimate is approved here.

## Expected change groups, not yet a deployable template

1. Local immutable launch-plan schema, controller entry point, bounded launch ASL,
   durable start gate, collector route and cancellation/reconciliation tests.
2. New controller Lambda role/log/function/version and launch-workflow role,
   STANDARD workflow/version. Exact resource count may change if collector needs
   a separate host; return for scope review rather than silently add resources.
3. Explicit dispatcher code/policy update for the pinned launch workflow;
   observer/finalizer functions remain unchanged unless tests prove a required fix.
4. Parent six-state dispatcher wiring and narrowly scoped invocation permission.
5. Immutable publication, exact change-set review and separate execution approval.
6. One separately approved bounded technical smoke, then required failure/restart
   evidence. Pilot14.5 and dissertation protocol remain separate user decisions.

## Alternatives

- Local operator starts workers: fewer cloud orchestration components, but requires
  the user's PC/session to remain available and conflicts with the desired cloud
  pipeline. Not selected without explicit user direction.
- Direct SQS-triggered controller: fewer orchestration resources, but requires
  separate delivery/retry accounting and changes the current fail-closed recovery
  design. Not selected without explicit review.

## Current verification and limits

verify-stage-runtime-local.ts ran against a dedicated DynamoDB Local container,
loopback-only, memory512MiB/CPU1, existing local image. Default real campaign store
and watchdog adapters were used; S3/ECS were mocked. After missing task-definition
failure, one reservation and dispatch binding remained durable. Replay caused no
second ECS description and zero RunTask calls; cancellation also blocked progress.
No refund was inferred. The container was stopped and its in-memory fixture data
discarded; no user data or persistent volume was removed. Build exit0. Last full
runtime suite601pass. This is not proof of real Fargate or full pipeline execution.

## Decision recorded / next approval gate

Local architecture approved and implemented. This decision is NOT permission to
publish/deploy, expand active IAM policies, or run tasks/workflows/experiments.
The grouped next-action proposal is in STEP14B_BOUNDED_LAUNCH_REVIEW.md; do not
interpret completion of local tests as Step14B cloud acceptance or pilot approval.
