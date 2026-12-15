# ADR0027: canonical epoch work-plan interchange

Status: accepted for local interchange/preparation. Cloud orchestration migration pending.
Date: 2026-09-12. Extends ADR0025/0026 and preserves deployed v14A contracts.

## Decision

Introduce `14B.work-plan.1` in `schemas/v14b/epoch-work-plan.schema.json`, with
C# `EpochWorkPlanJson` and TypeScript `epoch-work-plan.ts`. It maps the existing
BoundedEpochPlan and all ControllerParameters without changing their semantics.
Logical partitions, desired concurrency, hard concurrency/start ceilings and
campaign deadline are distinct. The contract remains at1..2partitions/workers,
at most3starts; encoding a plan is never permission to launch it.

Canonical wire bytes are compact UTF-8 JSON, no BOM/whitespace/newline, keys in
the order emitted by EpochWorkPlanJson.Serialize. Identifiers are strictly ASCII
letters/digits/dot/underscore/hyphen with an alphanumeric first character,1..128
characters. Digests are lowercase sha256-prefixed64hex. Numeric fields use plain
decimal integer notation. Deadline is positive and at most9007199254740991;
larger precision-sensitive integers require a different string-based contract.

Parsers require an independently supplied expected wire hash, validate typed
fields/relationships and exact canonical reserialization. Extra/duplicate keys,
alternate key order, whitespace, exponent/fraction number encodings and escaped
identifier spellings fail closed even with a recomputed matching input hash.
Examples are pretty-printed for humans; serializers produce the canonical bytes.
This is a constrained format, NOT a general JSON canonicalization standard.

The wire hash is SHA-256 of these exact bytes. It is explicitly separate from
existing local `BoundedEpochPlan.PlanHash`, which includes a different serialization.
Never replace stored local hashes or pass a wire hash to a local ticket expecting
PlanHash. Parse to a local plan and compute its local identity where needed.
The existing Step11 execution-profile hash is included and recomputed by both
languages, retaining its original field sequence and meaning. Configuration,
experiment or worker-count tampering cannot retain a valid profile hash.

JSON Schema checks structure/bounds; code additionally checks canonical bytes and
cryptographic/profile relationships. Passing schema validation alone is insufficient.
The shared example/expected files freeze a vector independently tested by C#,
TypeScript and Python's JSON Schema/fixture validation. This is encoding/validation
parity, not a cross-process/cloud dispatch or completed coordinator migration.

## Existing-envelope integration

`prepareEpochWork` is a pure TypeScript boundary linking validated plan bytes to
existing WorkIdentity, ExecutionEnvelope and RateSnapshot. It verifies execution
task class, configuration/experiment IDs, identical deadline, hard start/concurrency
ceilings and enough remaining time for the existing modeled task/watchdog/stop
window. It invokes the existing `estimateEnvelope` without altering its prices,
cost caps, task size or region rules. Returned partitions are immutable logical
IDs, not RunTask requests. Reserving the envelope cost happens elsewhere, once.

The prepared object is not accepted by the deployed coordinator or a queue yet.
The future host must atomically bind campaign/epoch history and recheck live
admission, independent watchdog, global capacity, cancellation and month cap.
It must retain full input/image/context/model/output provenance from enclosing
artifacts; this work-plan document does not replace them or authorize snapshots
as durable closure evidence. No task launch, IAM change or new monthly debit here.

## Compatibility and remaining work

Old local epoch/campaign formats, v14A messages/results/verifiers, deployed stacks
and worker image remain untouched. No automatic migration of prior artifacts.
Next integration: a durable host consumes this binding and actual controller
decisions, preserves global campaign counters across experiment IDs, and connects
launcher/worker/result verification as one versioned path with restart tests.
Scientific generation/training/selection/reduction and timing/cost reporting are
still separate outstanding gates before consolidated live approval and pilot.

## Actual Step11 decision bridge (2026-09-12 extension)

`epoch-decision-bridge.ts` consumes the existing C# ControllerDecision shape and
numeric enum values. It applies all supported parameter commands, validates source
epoch/config/profile and recomputed target profile, and preserves the existing
new-epoch/new-experiment convention. A shared scale-down vector is checked against
an actual HeuristicAdaptiveController invocation in C#, not only hand-built output.
Both runtimes agree on decision hash and target canonical work-plan hash.

Interop accepts generated ASCII reason codes and command values; sequence is a
nonnegative safe JSON integer. Arbitrary Unicode/custom values require an explicit
encoding extension, not guessed JsonSerializer escaping. Extra fields, duplicate
command kinds, unsupported modes, forged profiles and unversioned changes fail.
The hash formatter fixes field order, including nested commands, so a reordered
DynamoDB map does not manufacture a conflicting replay. It is not authentication.

The TypeScript receive/activate reducers preserve replay after activation, reject
stale/conflicting/pending commands and honor budget-stop without cancelling tasks.
Activation requires a source-bound terminal closure snapshot, zero active/running
counts, unexpired deadline and enough remaining total starts for the next initial
logical partition set. Hard campaign bounds cannot change. A test with one prior
start represents an explicitly terminal/aborted old epoch; it does not claim that
two old partitions completed with one start.

These reducers operate on trusted validated state snapshots only. They are NOT
durable read-modify-write transactions, AWS cancellation, a closure-proof writer,
or a financial admission ledger. A future host must validate persisted state and
atomically obtain closure/start/budget evidence from the authoritative root before
activating. Never accept arbitrary caller-supplied zeros as cloud closure proof.
Do not deploy this reducer independently of that host and worker/result routing.

## Bounded replay journal

`14B.decision-journal.1` retains the initial canonical work plan and ordered
decision/activation events, not a trusted cache of pending targets or last hashes.
`epoch-decision-journal.ts` reconstructs state through the validated reducers,
normalizes map order, checks digest/canonical bytes, rejects unknown fields/events,
and bounds input to64events/262144characters. Exact decision redelivery returns
the same history rather than appending a duplicate event. Stored duplicate events
are rejected. Activation observations cannot decrease cumulative starts or clock.

This is a local TypeScript persistence codec, not a DynamoDB CAS adapter. It does
not prove journal completeness/authenticity against malicious replacement, current
root admission counts, or that a recorded terminal observation actually occurred.
The future host must bind journal revision/hash to the initial registry and obtain
closure/counter evidence atomically. History exhaustion must fail closed, not
discard history or reset the budget. No old local/DynamoDB artifact is migrated.
