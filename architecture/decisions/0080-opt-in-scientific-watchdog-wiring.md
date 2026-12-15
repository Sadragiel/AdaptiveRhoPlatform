# ADR 0080: opt-in mixed watchdog wiring

Date: 2026-09-13. Local implementation verified; approved cloud update completed.

Deployment addendum: user approved exact dynamic dependent EventBridge rule and
Lambda permission change-set entries after confirming their resource definitions
were unchanged. First update rolled back on s3:GetObjectVersion; user repaired
exact pinned archive access. Approved retry1 reached UPDATE_COMPLETE and verified
code/template hashes plus fresh post-update heartbeat on an empty cluster.
This does not validate scientific task stopping or complete Step14B. Earlier
two-entry change-set constraint below was superseded only for the two reviewed
dynamic dependency entries; no general resource-scope expansion was approved.

The existing dev watchdog schedule remains the single inventory owner. An opt-in
ExecutionPlaneStack scientificWatchdogV2 property selects a separate Lambda entry
point that routes legacy, epoch and scientific tasks through the mixed adapter.
Default synthesis is unchanged. No second schedule or new compute is introduced.

Scientific store cancellation/release writes campaign STATE via transactional
PutItem, not UpdateItem. Existing watchdog read/update/condition permissions cover
the shared capacity and admission checks. The only additional grant is PutItem
on the existing control table, restricted to SCIENTIFIC_CAMPAIGN#v2-* leading
keys and us-east-1, requiring the leading-key context to exist. This grants no
launch, callback, S3, queue or deployment rights to the watchdog.

Important limitation: this handles attached scientific tasks only. Lost-launch
attachment reconciliation remains necessary before new scientific launch is
enabled. No new launches or workflow starts are authorized by this integration.

Live read-only comparison found local code drift in Launcher, Coordinator and
Reconciler as well. Do not deploy the whole local template. The proposed narrow
update copies the current deployed template and substitutes only Watchdog code
and its default policy. The projection verifies that the existing watchdog
policy is unchanged except for the scoped added statement. Preserve all other
resource definitions, parameters, version pins and outputs. A real change set
must show exactly these two modifications, no replacement, addition or deletion.

Approval boundary includes asset publication and change-set creation/execution.
Before execution confirm no active cluster tasks; if any exist, pause for review.
Afterwards inspect stack/events and scheduled watchdog health, without invoking
workers, sending queue messages or starting workflows. AccessDenied stops AWS
operations. This safety prerequisite does not complete Step14B.
