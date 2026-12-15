# ADR0089: trusted stage finalization composition

2026-09-13. Local-only implementation; not deployed or invoked in AWS.
finalizeScientificStageV2 binds existing APIs into this order:
parse full callback work/artifact -> inspectWorkflow -> active campaign and
fixed attempt membership -> trusted ECS STOPPED/exit0 observations -> recheck
snapshot -> existing semantic acceptance transaction -> durable callback claim
and single sendScientificCallbackV2 invocation.

One attempt for nonexecution stages, exactly two for successful execution smoke.
Replacement/general adaptive scheduling is NOT supported by this finalizer yet;
extra attempts are refused, not silently omitted from results/accounting.
No releaseStopped, reserve, launch, queue acknowledgement or retry. Validator
is mandatory host configuration; worker verified flags are never a substitute.
Existing acceptance API checks files/ancestry/claims; this composition does not
implement a new mathematical validator. Validation/read wrappers check abort and
deadline. Store transaction supplies race protection after external observations.

Uncertain acceptance prevents callback. Lost callback response requires durable
reconciliation; do not replay whole finalization (accepted insert-only record is
not overwritten). Already-accepted resume must use a separately verified stored
result/callback reconciliation path, not catch an arbitrary error and resend.

Verification: build PASS;5new tests PASS; full npm test465PASS,0failed/skipped/
cancelled,46628.4892ms. New tests use doubles for store/observations/semantics,
and real callback composition. No claim of production validator or AWS pipeline
acceptance. Tests cover order, workflow mismatch, wrong/failed/running task,
membership, snapshot drift, cancellation, semantic rejection and uncertain write/send.

Next boundary requires selection of a trusted cloud semantic-validator runtime;
see plan/STEP14B_VALIDATOR_RUNTIME_DECISION.md. No new infrastructure assumed.
