# ADR0085: per-attempt execution result handoff

2026-09-13. Local implementation and real-process integration verified.

Execution partitions must not race to publish the common stage manifest.
Each publishes a content-addressed object, then inserts an immutable reference
under pk SCIENTIFIC_WORKER_CLAIM#campaign#execution, sk RESULT#attempt.
Reference has exact execution/campaign/configuration prefix, SHA256, non-null
S3 version and bounded byte length. It is UNTRUSTED evidence, not acceptance.

recordExecutionReport requires a live attached execution attempt, active campaign
and matching durable worker claim. Its transaction fences campaign revision and
claim digest and requires result absence. No automatic mutation retries. Lost
committed response is reconciled with inspectExecutionReport; never rerun a
process or overwrite the result. The inspection intentionally works after STOPPED.
It validates stored canonical bytes, reference scope and exact task/claim binding.
No stage acceptance, callback, capacity release or RunTask authority is added.
The existing offline own-claims IAM draft covers the new row; no AWS IAM changed.

This is application-enforced insert-only behavior, not an IAM guarantee against
a compromised worker. Existing stage-role write scope covers the campaign/stage
claim partition, not one task. Coordinator must independently verify every result,
lineage and equation and require all reserved members STOPPED before acceptance.

Local chain now publishes both results during monitored execution, discards
process-local return values and reconstructs aggregate input from durable
references after STOPPED. Real DynamoDB Local transactions and C# computations;
S3 immutable-version/image/ECS observations remain doubles. Existing aggregate
acceptance and independent Python equation validation remain in force.

Verification: npm run build PASS; npm test444PASS,0failed/skipped/cancelled,
41980.2004ms. New5tests exercise bounds/foreign keys, transaction fences,
cancelled/expired/stopped/unclaimed attempts, lost response, overwrite rejection,
retry refusal and corrupt/different-claim inspection.
scripts/verify-step14b-stage-store-local.ps1 -ScientificRunId
9ea1efc6749545e39dbbc35fb87837e1 -RealTraining PASS, exit0.
Evidence: artifacts/step14b/stage-store-a9ee960203d54fc0a2b84976252676fb.
executionReportHandoff:2, coordinatorReadAfterStopped:true,
processLocalResultsReused:false. Both real C# partitions recovered23;6DProws;
six stages accepted,7attempts/all stopped; owned emulator removed.
Nested audit statistics are older fixtures; use freshExecution/freshReduction,
actualStage and executionReportHandoff entries for new evidence only.

Remaining: reusable cloud execution host/publication and strict report-envelope
parser, trusted coordinator aggregation wiring, reviewed image/task-role/task-def
integration and separately authorized live failure/scale/cost tests. This does
not deploy a worker or complete14B. No new AWS authority inferred from DP design.
