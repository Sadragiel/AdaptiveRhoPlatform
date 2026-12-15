# ADR0131: independent mixed adaptive watchdog host

Date: 2026-09-16. Status: accepted for LOCAL implementation only.
Extends ADR0130; no cloud publication/deployment/launch authority.

## Decision

Package an opt-in watchdog entry in the actual .NET/Node/Python host. Its closed,
hash-pinned scope binds up to four explicit campaigns to their immutable grant,
initial session, runtime and one qualified watchdog function version. The event
contains only its schema version. No event chooses an action, campaign or SDK
endpoint. Lambda temporary credentials are isolated from operator profiles.

Reuse the existing mixed inventory and epoch/scientific reconciliation. Extract
the scientific inventory callback into one shared function; its behavior remains
the same. Adaptive reconciliation uses the existing actual C# session reducer
and task lifecycle, not controller ticks, a copied algorithm or worker testimony.

One 55-second invocation-wide deadline and a 256-send shared cap apply to all
legacy and adaptive SDK paths. SDK retry is disabled. The facade accepts only
ListTasks/DescribeTasks/StopTask and the reads/conditional accounting writes
needed by the stores. It cannot RunTask, publish objects or invoke a workflow.
AccessDenied exhausts the shared send budget: neither client sends afterwards.
Deployment IAM must independently enforce the same limits.

The host defers the old ledger heartbeat. After inventory, it follows strong
stored adaptive bindings for still-active reservations missing from ListTasks.
An unattached dispatch uses the existing bounded discovery. Unknown/corrupt or
unresolved tasks do not become STOPPED by absence. No health is published if any
inspection/reconciliation is incomplete. Only after success does one conditional
write publish legacy+adaptive timestamps and scope hash atomically; a regressing
clock cannot overwrite newer health.

Deadline/cancellation requests stop; capacity is released only on independently
observed STOPPED with matching provenance. Failed starts retain their reservation.
An ambiguous stop intent is not blindly resent and can escalate after stop grace.
Cancellation must use the durable cancellation flag; funded grant fields are
immutable, not deleted/rewritten as an emergency-stop mechanism.

## Deployment boundary, not implemented here

The candidate image entry uses the prospective name
`adaptive-rho-dev-adaptive-watchdog`. The deployed legacy watchdog is untouched.
Future reviewed IaC must retain one independent schedule, bind its qualified
target/input/alarm/IAM, and preserve old/epoch/scientific coverage. Do not create
an additional concurrent schedule or assume a container image can be substituted
into the existing ZIP Lambda without a reviewed migration. Generic host images
contain no `/app/watchdog-scope.json`; absent binding fails closed.

Health does not prove ECS is strongly consistent or that AWS will honor stop on
time. The watchdog, stop grace, invocation timeout, alarm and human escalation
must be included in the full cost/safety envelope and live acceptance. Do not drop
a campaign from the pinned inventory while any reservation is unresolved.

## Evidence

See `docs/verification/STEP14B_ADAPTIVE_WATCHDOG_HOST.md`. Actual C#/DynamoDB Local
with synthetic ECS/time/money: one start, no controller ticks, unlisted expired
owner stopped once; STOPPING retained capacity, STOPPED released it; reserve100
retained. Unknown task, incomplete pagination, AccessDenied and clock regression
withheld health. Independent Python artifact verification passed. Full local
infra regression1021PASS; selectedPython256PASS. Packaged official RIC tests pass.

This is local safety evidence, not a scientific result, a live AWS stop proof, or
completion of Step14B. Six-stage ancestry/finalization, grant preparation, IaC,
full cost and fresh AWS acceptance remain.
