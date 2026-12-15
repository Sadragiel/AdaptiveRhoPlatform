# ADR 0140: Immutable upstream routing and adaptive operational cutover

Date: 2026-09-17. Status: accepted for local implementation; cloud changes unapproved.

## Context

The adaptive hosts have observed versions, but the saved upstream deployment
still targets the previous scientific campaign. The legacy renewal composer
predicts peer versions using old-version+1. That cannot safely bind new controller,
observer and dispatcher versions mutually with their workflows. Repeated
deployment to chase version counters is not an acceptable migration strategy.

The user approved local preparation of ten 9–11-bit contexts, r=8, one initial
adaptive worker, at most two concurrent and eight adaptive starts. Four upstream
tasks are additional. A combined USD1 reservation is conditional on a fresh full
cost PASS. This is not authority to deploy, activate, fund or run.

## Decision

Add opt-in upstream entrypoints; do not change the legacy handlers or the frozen
adaptive host image. The new deployment profile contains only acyclic observed
dependencies: campaign/configuration/scope, validator, finalizer, companion and
immutable launch-plan reference. Three versioned contracts are introduced:

- `14B.scientific-upstream-profile.1` (canonical JSON plus SHA-256);
- `14B.scientific-upstream-binding.1` (full legacy dispatcher/launch pins);
- `14B.scientific-upstream-registry.1` (sealed row containing profile and binding
  hashes at `SCIENTIFIC_UPSTREAM_RUNTIME#<campaign>` / `BINDING`).

After qualified GetFunction/DescribeStateMachine readback, a separately approved
registrar may conditionally create the binding exactly once. No version is
inferred. Runtime reads are strongly consistent and restricted to one row;
runtime roles cannot write it. A record is routing evidence, not a paid grant.
Existing launch, observer, validator, admission and campaign checks remain in
force. Missing/corrupt/foreign/expired bindings fail closed; no latest-version
fallback or automatic replay. Only generation/evaluation/training/selection are
accepted on the new upstream path, in both code and IAM.

Deploy in acyclic phases: validator → finalizer → companion → three upstream
hosts → two upstream workflows → scoped IAM. All five upstream functions stay
disabled until a separately approved coherent activation. Lambda versions are
additive and retained; workflow-version revision changes require explicit Retain
review. Task definitions are not rewritten to hide IAM dependency effects.

The adaptive ExecutionPlane composer proposes scoped runtime policies, one
gateway alias switch, bounded concurrency and replacement of the existing
watchdog target. It copies hash-reviewed legacy cleanup rights (except the old
log destination), adds the adaptive reconciliation rights, redirects the existing
error alarm, and disables the old watchdog. No second schedule is created.
Scheduled watchdog invocation is a real activation effect and must be named in
the approval. The old task, URL, versions, roles and historical records remain.

The ControlPlane tail migration binds the actual renewed dispatcher, adaptive
launch and completion gate. Legacy execution/reduction no longer run on this
parent graph; the initial four scientific stages and cancellation remain.

## Boundaries and consequences

- All composers are local and return `deployable=false`/`launchAuthorized=false`.
  Integrity checks do not imply human authority or verified financial evidence.
- Existing six-stage accounting is conservatively retained, despite restricting
  execution to four upstream stages. Unused reserves cannot be silently removed
  just to fit USD1. Full fresh parent+adaptive accounting is still required.
- DynamoDB LeadingKeys scopes partitions, not sort keys. Write-once requires the
  registrar's conditional PutItem, exact readback, and no runtime mutation rights.
- Reserved Lambda concurrency does not isolate retained versions: invocation
  policies must bind reviewed qualified versions and the one IAM gateway alias.
- Fresh idle/unfinished reservation checks, both change-set views, stop rights and
  readback are mandatory. AccessDenied/out-of-scope differences halt cloud work.
- This change does not alter scientific outputs, scoring, mathematical checks,
  adaptive epoch semantics, or dissertation claims. Local PASS is not cloud PASS.

## Verification

Typed parsers, negative scope tests, legacy-host delegation, acyclic deployment
with deliberately nonconsecutive versions, IAM capability tests, 130/97-resource
baseline preservation, single-watchdog/alarm continuity and parent-tail tests.
Publication, registry write, live activation, cost PASS and technical acceptance
are separate evidence gates, not simulated successes.
