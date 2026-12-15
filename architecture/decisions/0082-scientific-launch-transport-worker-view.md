# ADR0082: scientific launch transport and token-free worker view

2026-09-13. Local implementation only; no AWS calls in this checkpoint.

scientificLaunchRequestV2 constructs a single-task RunTask request from an
immutable dispatch and trusted host network configuration, not queue-supplied
network choices. It checks observed task definition revision, immutable image,
stage role, X86_64 Linux, 1 vCPU/2GiB, non-root read-only container and scientific
command. Container entry-point overrides and injected environment/secrets are
refused. Overrides carry identifiers and hashes, not callback capability.

launchScientificAttemptV2 requires SDK maxAttempts=1, watchdog health, an
acknowledged insert-once launch intent and final active/deadline checks before
one RunTask submission. It does not reserve/register campaigns, delete messages,
retry, switch capacity provider or refund reservations. Uncertain responses
retain the intent for recovery. Actual task metadata is independently verified
before attachment using ADR0081. Cancellation can race submission; watchdog
reconciliation remains necessary, not an atomic no-launch-after-cancel claim.

The external queue/controller parser still requires a raw callback token.
Internal worker projections replace it with callback_token_hash while preserving
the existing canonical input digest. workerBody reconstructs and verifies that
projection from persisted binding; worker-facing adapters accept it. The worker
taskToken getter throws, and launch/callback claim boundaries reject the view.
The hash is an identity binding, not authorization to finish a workflow. Existing
raw-token fixtures remain compatible. No persisted callback token is introduced.

Validation: npm run build PASS; npm test 429 PASS, zero failures/skips/cancellations,
47412.8064ms. After final entryPoint rejection, targeted launch/worker-view tests
8 PASS. Real DynamoDB-local verification PASS at
artifacts/step14b/stage-store-3486e63fa22b4275ac4412b3ef1a4493; worker hash view
shares dispatch/claim identity with controller view and cannot claim launch.
Harness reused scientific fixture 9ea1efc6749545e39dbbc35fb87837e1; this is not
a new scientific measurement. Its owned container was removed by the harness.

Remaining: deployable scientific container entry, scoped versioned artifact
reader, queue coordinator, cloud DP bridge and end-to-end launch integration.
Current deployed worker image does not implement --scientific-v2. Pure request
validation is not proof of image behavior or complete IAM/network safety.
The additive scientific workflow is locally tested but not deployed. Separate
publication/change-set authority precedes cloud updates; experiments require
their own reviewed bounded protocol. Step14B is not complete.
