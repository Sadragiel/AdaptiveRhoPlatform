# ADR0081: scientific launch intent and lost attachment recovery

2026-09-13. Local implementation accepted; watchdog recovery bundle deployed.

Deployment addendum: user approved publication, exact new archive version read
grant and subsequent change-set execution. CloudFormation UPDATE_COMPLETE and
post-deploy template/code/heartbeat verification PASS. No scientific tasks were
launched; actual lost-launch recovery still needs a separately approved live test.
The local-only deployment statements below describe the initial implementation
checkpoint and are superseded by this addendum only for the watchdog bundle.

Before a launch submission the trusted coordinator must bind immutable dispatch,
reserve campaign capacity and claim one LAUNCH_INTENT per attempt. claimLaunch
checks workflow/input identity, dispatch digest, active campaign and deadline,
then conditionally inserts token/digest with campaign revision fencing. The
UUIDv4 launch token must become ECS startedBy. ScientificDispatchHash must be
included alongside ScientificCampaignId/ScientificAttemptId/ScientificConfigurationHash.
No callback token is stored in this intent. Launch transport remains future work;
this method alone is not a complete RunTask request or deployment authorization.

Only acknowledged insertion may precede one launch submission. A lost response
must never trigger a fresh launch. inspectLaunch is reconciliation-only. It does
not reset starts, refund money or release capacity. Intents with no discoverable
task remain unresolved rather than being treated as evidence of no launch.

Recovery checks actual DescribeTasks ARN, cluster, task-definition revision,
startedBy and all identity/dispatch tags against the persisted intent. Duplicate
or mismatched tags refuse attachment. Attachment after cancellation is deliberate:
the watchdog then knows which task to stop. Capacity is released only by existing
STOPPED reconciliation, not by attachment. Another ARN conflicts with the first
binding. Lost attachment acknowledgement is surfaced without automatic retry.

Mixed watchdog invokes recovery only for unattached reservations; existing
attached-task behavior remains. This changes source for a future watchdog update,
not the already deployed bundle. Runtime IAM does not need new actions: attached
state uses the already granted campaign PutItem and existing admission condition
checks. Publishing a new zip still needs the separate approved pinned-version
CloudFormation read grant. No AWS writes were performed during this work.

Limitations: unobserved launches, RunTask request construction/transport, input
handoff, scientific queue coordinator and aggregate treatment of unclaimed failed
attempts are not solved by this recovery boundary. No failure/scale experiment or
scientific speedup is claimed. Preserve these gates before any paid launch.

Checks: build PASS; full infra suite420PASS,0failed/skipped/cancelled,
49434.9571ms before adding final mixed-recovery test; final recovery suite4PASS.
Real DynamoDB-local harness PASS, artifacts/step14b/stage-store-77a1fb2f223d411486646c950ed54cc8;
insert-once launch intent and token-free inspection verified. Harness reuses
audited scientific fixtures; no fresh science measurements or AWS calls.
