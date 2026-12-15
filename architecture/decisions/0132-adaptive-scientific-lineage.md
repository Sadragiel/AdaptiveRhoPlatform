# ADR0132: accepted scientific ancestry and adaptive read-only finalization

Date: 2026-09-16. Status: accepted for LOCAL implementation only.
Extends ADR0130/0131. No AWS publication, deployment, funding or launch authority.

## Decision

Bridge the first four ACCEPTED scientific-v2 stages to an adaptive source bundle.
Reuse exact-version stage manifests, accepted completion records, parent revision,
image pins and file hashes. Require the selected held-out TEST context and bind
the chosen candidate to the accepted model, generation and training manifests.
The parent campaign configuration hash is not the selected walk hash: retain both.
This bridge consumes accepted records; it is not a replacement for the existing
generation/evaluation/training/selection mathematical validators.

Keep the full parent campaign ID in a closed lineage record. Derive a deterministic
32-character source experiment ID from parent ID/hash, policy and walk hash. The
actual C# controller deliberately limits the initial ID to leave room for epoch
suffixes. Do not weaken this bound or truncate a human-readable parent ID.

Read-only finalization requires the actual-controller-validated terminal session,
matching initial-session and lineage pins, every durable dispatch, matching ECS
STOPPED observations, exact input/result object versions, accepted receipts and
fresh independent equation validation. Preserve frozen context/policy and work
bounds across epochs. Include failed attempts and aborted prior epochs; they do
not disappear from cost reservations or attempt counts. Reject inconsistent
scalars and state/provenance changes during verification.

A reduction can only be derived from a frozen in-process verified receipt, not
from deserialized worker JSON. It records TEST/model/walk ancestry and all attempt
counts, but sets billing and independently measured performance claims to false,
with null billed cost and comparative speedup. Reservations are not AWS charges.
Closed JSON schemas supplement, but do not replace, the semantic checks.

The v1 `edwards_convertible` context is still serialized using Weierstrass a,b,x,y
(CandidateGeneration.ContextDocument). The independent bounded equation checker
therefore accepts that capability label while retaining all Weierstrass curve,
prime/subgroup and scalar-equation checks. The actual `edwards` coordinate label
remains unsupported. This is NOT evidence of Edwards execution or large-field
ECDLP capability. The explicit validation regime remains bounded-weierstrass-pq4096.

## Boundaries and remaining integration

This module does not publish, accept a durable parent stage, invoke callbacks,
fund, create sessions, or start workers. The trusted parent ports must expose
accepted records only. Final output is a point-in-time proof, not a transaction.
The future durable acceptance transaction must fence both returned parent and
session digests and preserve callback idempotency. Do not reuse the fixed-two
execution aggregate writer: its owner/input claims are a different protocol.

The local proof uses real saved upstream semantic replay, new real C# workers,
actual DynamoDB Local and independent Python equations. Parent accepted-store
metadata, ECS observations and money are explicitly simulated. The tests do not
claim a new training run, adaptive cloud scaling, performance advantage or pilot
readiness. Grant preparation, host/workflow acceptance integration, opt-in IaC,
one-watchdog migration, complete cost review and approved live acceptance remain.

The old packaged host contains the previous equation checker. Preserve it as
historical evidence; rebuild and verify the next candidate after binding the
remaining host integration, before any grouped publication/deployment proposal.

## Evidence

See `docs/verification/STEP14B_ADAPTIVE_SCIENTIFIC_LINEAGE.md` for immutable proof
paths, actual equation23G=Q, retained failed checks, test counts and next actions.
Full14B remains IN_PROGRESS; no AWS account operation was performed.
