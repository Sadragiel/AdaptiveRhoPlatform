# ADR0141: versioned discretionary scaling, full financial reservation

2026-09-17. Accepted by the user for LOCAL implementation and verification.
No cloud publication, deployment, IAM, activation, funding or execution authority.

## Decision

Add optional `ControllerBounds.ReservedOverheadPolicy`, schema
`14B.reserved-overhead-policy.1`, with required integer `FixedReservedMicroUsd`,
`MaximumMicroUsd`, and `EvidenceHash`. Bounds and the controller memory hash bind
this policy; the initial session hash, preparation intent and pinned controller
scope bind it to the campaign. TS preparation and every host cost calculation
require exact equality with the pinned cost evidence, fixed reserve and ceiling.
Worker telemetry and tick events cannot supply/override it. Evidence freshness
is still enforced by existing launch budget/service-review gates, not inferred
from a syntactically valid hash or local draft.

Full `EstimatedCostUsd`, full admission reserve, per-start nonrefundable ledger,
combined USD1 and monthly accountUSD20/devUSD5 limits are NOT reduced. The full
estimate is still fixed + ticks*perTick + allStarts*perStart. It is a conservative
planning estimate, not actual billed usage. The hard95% stop remains first and
uses full cost/full budget, even before the minimum telemetry window or cooldown.

Only soft80% scale-down uses `(estimate-fixed)/(limit-fixed)`. Require
`0 <= fixed < limit <= 1,000,000microUSD`, matching sample limit, and estimate
at least fixed. Do not clamp a negative fraction or hide an overspend. With the
current fixed reserve135324 of167000, hard95 occurs before variable80; that
priority is intentional. Tests use a smaller fixed fraction to prove soft80
itself still works exactly at its boundary.

## Wire compatibility and release implications

Absent policy is omitted from JSON, so old canonical states, memory hashes,
request hashes and decisions are unchanged. New runtime reads old archives
byte-for-byte. This is NOT forward compatibility: an OLD strict reader must
reject a NEW policy field. The nested schema supplies opt-in versioning without
silently reinterpreting old `adaptive-session.1/.2` data.

Workers consume the complete session through `AdaptiveWorkerAssignment.Parse`.
Therefore the release must include BOTH a new host and a new worker image with
the same `AdaptiveRho.Parallel.dll`, not only a controller image. Keep old images,
task revisions, versions, grants and evidence. New worker task revision/digest,
worker DLL pin, host profiles, inventories, capsule and scopes must be rebound
through the future reviewed dependency order. Never use an old package receipt
as proof of this correction, or modify a historical initial session in place.

## Verification and limits

See `docs/verification/STEP14B_ADAPTIVE_COST_POLICY_REPAIR_LOCAL.md` for real C#,
DynamoDB Local and network-disabled Linux container proofs, commands and pins.
Ten-second synthetic telemetry satisfies the8reports/60s coverage inequality;
it does not prove real Fargate startup, controller scheduling or scientific gain.
Full financial and timing review remains mandatory before a new paid approval.

Follow-up2026-09-17: the TS inbox observer's cost-safety wakeup must use the same
full-hard/discretionary-soft split. Otherwise duplicate, still-fresh polls above
full80% erase C# telemetry baselines before a new sample arrives. The correction
and four negative/boundary tests are in STEP14B_ADAPTIVE_RUNTIME_RENEWAL_LOCAL.md.
Host package e5bc5067 supersedes52f9325e; worker5e40bd5b remains compatible.
User subsequently chose a short real-workload cloud acceptance with no mandatory
observed1→2 transition. This does not remove controller functionality, local
scale/replay/safety tests, or the need to report missing live scaling evidence.
