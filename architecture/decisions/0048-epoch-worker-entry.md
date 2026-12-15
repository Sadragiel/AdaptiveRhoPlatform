# ADR0048: manifest-gated epoch worker entry

2026-09-12. Local image/source implementation; no publication or deployment.

cloud-worker-main accepts exactly --epoch-v1 with no additional arguments.
runEpochWorkerMain validates an immutable runtime manifest opt-in
epoch_worker_version=14B.epoch-worker.1, no interruption spec, code/DLL hashes,
root/token/dispatch/image identity, dedicated artifact bucket, task-local metadata
URI and deadline within600seconds before constructing S3/DynamoDB clients.
Legacy modes/default Docker CMD are unchanged. Build script -EpochWorker opt-in
adds the manifest marker; environment alone cannot enable an old image.

The entry verifies dispatch hash, deadline, image and bucket account, then runs
trusted identity bootstrap, reloads pinned input, publishes verified output and
reconciles persisted output. Only then can epoch_execution_complete be printed.
Errors use the existing redacted failure record and nonzero exit. SIGTERM/SIGINT
propagate through the existing abort controller; deadline bounds apply. SDK calls
retain individual timeouts and maxAttempts1. A call already in flight may finish
after cancellation; durable guards and no-success-on-abort still apply.

This mode intentionally has no queue acknowledgement, Step Functions callback,
lease reclaim, launch, capacity release or automatic publication retry. Uncertain
publication requires external read-only reconciliation. The independent watchdog
releases only after observed STOPPED. Production completion/callback orchestration
is still separate work.

Local tests verify composition with doubles and negative startup behavior in an
actual non-root/read-only/no-network image. Positive full epoch container execution
is still pending. Image remains local; no AWS roles or deployed definitions changed.
Build code_revision records current Git HEAD, which does not capture uncommitted
platform files; bundle/image hashes identify this local build. A publishable source
snapshot/provenance review remains required before a scientific cloud release.
