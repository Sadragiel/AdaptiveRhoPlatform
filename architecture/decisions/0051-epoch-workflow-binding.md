# ADR0051: preserve original workflow identity across epoch transitions

2026-09-12. Read-only local implementation; not wired into deployed coordinator.

An adaptive target has its own experiment/configuration identity, while the
Step Functions callback still belongs to the original admitted workflow. Never
rewrite that callback's configuration hash to match the target. Inspect the
immutable initial registry binding and validated transition target, then read
admission, original experiment metadata and callback in one transactional snapshot.

Require current target identity, original execution work identity, unchanged
envelope/deadline, active workflow metadata, matching original configuration,
undelivered/nonfailed callback and a scoped dev execution ARN. Validate callback
token with the existing message parser. Return only its SHA256 fingerprint, not
the token. No writes, callback invocation, capacity changes or budget operations.

The inspection descriptor is not callback authority. It does not verify result
artifacts, acquire a completion claim, prove capacity drained or eliminate the
race after the snapshot. Combine with artifact reconciliation, then conditionally
persist a completion decision tied to the same callback before guarded delivery.
An ambiguous delivery requires workflow-history reconciliation, never inference
from this descriptor. Keep existing 14A coordinator behavior unchanged until the
new route and race/uncertainty cases pass integration tests.
