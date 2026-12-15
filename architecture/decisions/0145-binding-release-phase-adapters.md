# ADR 0145 — inert controller and launch release adapters

Date: 2026-09-17. Status: accepted for local integration only.

## Decision

Add `controller-binding` and `launch-binding` to the existing receipt-driven
CloudFormation transaction. Reuse the reviewed pure add-only composers and
both-view/full-template reviewer; do not create another deployment mechanism.

The controller workflow is bound to actually observed adaptive host versions.
The next phase obtains the controller's physical version from CloudFormation,
checks its qualified and latest definitions, and uses that observed ARN. No
future version counter is predicted. Existing adaptive versions remain intact.

Launch binding requires full bytes read from the exact previously published
capsule S3 version before writes and again at readback. Verify bucket owner,
version, byte length, encryption and SHA-256. Local capsule integrity is not a
financial or execution approval. The new launch host remains concurrency zero,
logs-only, with the existing gateway alias and watchdog left unchanged.

The shared AWS session permits only version-qualified GET of a bounded
`adaptive-launch/v2-*/<sha256>.json` key in the existing dev artifact bucket.
It does not permit artifact publication, listing or latest-version reads.
Temporary credentials come from the existing named deployment profile, in
memory only, with inherited AWS credential/endpoint overrides removed. This
code has not made a live AWS request and does not expand an active IAM policy.

Pass the existing approved timing-decision bytes through the execution-cutover
composer. Without this explicit propagation the adopted 120-second runtime
would fail the already-required six-start capsule check. Missing or modified
decision bytes still fail. The fix does not weaken the financial gate or grant
activation authority; operational cutover includes scheduled watchdog calls.

## Evidence and limitations

See `docs/verification/STEP14B_BINDING_RELEASE_TRANSPORT_LOCAL.md`. The connected
two-phase tests use nonconsecutive synthetic future workflow/Lambda versions
37 and 49, raw API-shaped responses, actual transaction journaling and full
template projections. Their predecessor receipts are marked local fixtures;
they are not proof that the two branches have been deployed together in AWS.

Nine of thirteen release adapters now exist. Upstream IAM, execution cutover,
parent cutover and final upstream activation adapters remain. Complete the group
driver, real permission inspection, immutable publication/routing integration
and full financial/timing review before asking for grouped deployment approval.
No image/ZIP/runtime source rebuild is implied by these operator-side changes.
