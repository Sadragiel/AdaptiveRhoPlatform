# ADR0130: bound controller host, durable ticks and finite scheduler

2026-09-16. Local Option A integration. No AWS change/run authority.

## Trusted controller composition

Reuse the actual C# session reducer through the installed runtime. The new
controller host composes existing task reconciliation, authenticated inbox
observation, independent result collection, epoch boundary activation and owner
admission. The host does not implement another concurrency-selection heuristic.

An immutable, hash-pinned, closed-schema scope fixes campaign/grant/initial
session, source bundle/configuration/code/runtime inventory, qualified Lambda
version, exact workflow execution, deadline, samples, ticks, starts and money.
The request contains only schema, execution ARN and sequence. Lambda context
supplies function version/ARN/request ID. Workers cannot select inputs, policy,
cost, controller command or arbitrary resources through this entry point.

The event's execution ARN is a scope assertion, NOT caller authentication.
Future IAM must restrict the qualified Lambda version to the approved workflow
role and withhold direct invocation/controller journal access from workers.
The generic image deliberately contains no campaign scope/source; deployment
binding and separately funded/initialized session are still prerequisites.
This handler cannot create/fund a session or change monthly reservations.

## Immutable epoch inputs

The source bundle passes existing scientific provenance validation. Only the
epoch experiment ID and distinguished bits are substituted from the validated
C# plan; context bytes, selected candidate bytes, configuration hash, code,
walk count and segment limit stay fixed. C# supplies batching, concurrency,
partitioning and restart policy separately. Switching selected candidate is
not silently allowed under this scope.

Each derived input uses its exact campaign/epoch/content hash key. Read existing
version and full bytes first; otherwise at most one conditional SSE-S3 PUT, then
verify exact returned version/bytes. A lost commit response may be reconciled
with reads, never an overwrite or second PUT within the call. AccessDenied or
aborted operations propagate immediately. Both logical partitions reuse one
epoch object. Collection remains independently mathematical, not a worker claim.

## Durable tick journal and conservative cost

Tick admission is one DynamoDB transaction checking funded uncancelled grant,
initial session, scope hash, execution ARN and deadline; advancing only from the
previous DONE cursor; and inserting the unique RUNNING tick. No lease takeover.
A lost claim ACK does not grant execution. A duplicate RUNNING tick fails closed.
DONE replay returns the immutable prior result without re-running the controller.
Completion atomically writes result/hash and DONE cursor; an uncertain completion
permits one read-only exact-result check, not a second transaction. Denied calls
do not trigger reconciliation reads. The independent watchdog is still required
because interrupted ticks intentionally do not auto-restart.

The controller receives a trusted conservative estimate:

`fixed allowance + (claimed sequence + 1) * per-tick allowance + all start reservations`.

Stopped/failed starts are never refunded. The whole configured ticks/starts
envelope must fit its approved ceiling, and the session's initial identity,
deadline/start/capacity/reserve limits must match. A cost-evidence hash binds the
future reviewed worksheet. This is NOT pricing discovery, an AWS invoice or a
proof of the full six-stage/monthly budget. Test values are synthetic. Fresh
rate/volume evidence and the existing account finance gate remain mandatory.

## Finite scheduling

The offline STANDARD-workflow definition builder unrolls <=128 sequential ticks
with fixed index, interval, task timeout and overall <=3600s timeout. It targets
only the qualified controller version. Exact execution identity, no redrive,
zero RetryCount and deadline are checked before every invocation. Response
version, campaign, sequence and cost identity are checked afterward. Only
progress/draining continue; completed succeeds; other results/errors/bound
exhaustion require attention. No Retry clause, cycle, funding, direct ECS action
or caller-selected function is present. Maximum states entered is3*tick limit.

The implementation follows the documented [JSONata Task fields](https://docs.aws.amazon.com/step-functions/latest/dg/state-task.html)
and [optimized Lambda integration](https://docs.aws.amazon.com/step-functions/latest/dg/connect-lambda.html).
Unit tests evaluate the actual expressions and walk the graph. No deployed
Step Functions service validation or invocation is claimed.

## Evidence and next gate

Actual C#/DynamoDB Local + synthetic cloud/time/telemetry/money: cold host ticks
produce1->2, wait for old STOPPED, activate and admit two owners; duplicate has no
new dispatch; exactly two immutable epoch inputs. Concurrent tick claims have
one winner. Lost input/completion ACKs reconcile; unresolved tick cannot advance.
All three mock failed attempts and300synthetic microUSD reserve remain; global0.
Independent evidence checker and updated official-RIC image QA pass.

See STEP14B_ADAPTIVE_CONTROLLER_HOST.md. Still required: actual mixed-watchdog
host integration, six-stage ancestry/finalization, opt-in deployment binding/IAM,
whole-run cost worksheet and one grouped AWS proposal, then fresh live approval.
Old fixed-two route/results/financial ledger stay untouched; full14B not complete.
