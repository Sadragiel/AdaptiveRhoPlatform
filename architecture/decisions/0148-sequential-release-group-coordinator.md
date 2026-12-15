# ADR0148 — one receipt-driven group, explicit phase authority

Date: 2026-09-18. Accepted for local integration, not live deployment.

## Decision

Use one sequential coordinator for the existing13 phases. A common factory
dispatches to their actual composers/CloudFormation adapters. Each phase starts
only after previous qualified readback and verifies both stack hashes against
the evolving chain. Parent cutover updates the control-stack hash; final
activation must bind that exact updated control-stack hash.

The immutable account-free group plan pins its reviewed input/source inventory,
approval identity, initial two-stack hashes and bounded validity window. The
phase plans inherit that window; resume cannot extend it. Actual future version
numbers come from predecessor observations, never guessed counters.

Materialization must be read-only/local and recover the exact persisted inputs
for an interrupted phase. Immutable S3 publications and sealed registry writes
need separate bounded publication/registration receipts and authority; they
cannot hide inside the materializer. The production materializer, immutable
input storage/recovery and publication/registration wiring remain outstanding.

An explicit authority evaluator must approve each resulting exact phase-plan
hash against the reviewed group. It may do so automatically for all in-scope
phases of a user-approved group; there is no need for a UI confirmation after
each harmless substep. No permissive default evaluator is provided. Out-of-scope
or unavailable authority returns an actionable boundary before cloud writes.

## Resume, polling and final proof

- Persist every write intent before sending. On uncertain writes, reconcile
  the same identity; never retry the mutation. Exceptions stop the group.
- Poll only known in-progress states within one shared group polling budget,
  at most ten minutes, and report meaningful progress through a callback.
- Stop at a prepared/pending phase rather than invent downstream versions.
- Reconcile already-sent execution after approval expiry read-only. Do not
  start a new phase until authority is valid; never silently renew approval.
- Validate historical completion records without re-materializing or calling
  AWS for those old phases. Always obtain fresh final readback/readiness for
  BOTH current stacks before reporting group-deployment-verified.
- Never infer experiment funding or launch authority from group completion.

## Acceptance boundary

The orchestration tests use synthetic ports to isolate ordering, authority,
failure and restart behavior. Factory tests separately exercise all13 real
composers; phase tests cover their API-shaped adapters. This does NOT yet prove
one end-to-end production-materialized release or effective AWS permissions.
No live CLI entry point exists. A runnable grouped proposal remains NOT_READY
until the production materializer, permission/financial/opposite-plane gates,
sealed routing integration and final verifier are implemented and accepted.
