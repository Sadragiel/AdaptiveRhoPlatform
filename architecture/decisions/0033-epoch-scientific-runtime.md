# ADR0033: epoch-aware scientific runtime and result identity

2026-09-12. Local implementation, not deployed.

ScientificRuntime gains optional trusted-host epoch scope: canonical plan/hash,
root admission ID and launch token. executionHandler validates the plan and
requires a shared runtime, image digest and in-range partition. Runtime/shared
scope is copied before asynchronous work. Epoch input must already identify the
target experiment/configuration and use the plan's distinguished bits; the host
must create/validate the target input, not relabel historical bundle bytes.

Epoch mode uses plan batch_size and logical_partitions instead of old fixed16/2.
One local worker remains per process, regardless of desired campaign concurrency.
Max lease attempts is capped at min(3, restart_limit), matching the existing
bounded adapter inequality without expanding the old attempt bound. Task allocation
and desired concurrency remain scheduler responsibilities, not worker_count or
walk_count aliases. They are included in the validated execution profile.
Timeout is capped by the plan deadline and existing runtime timeout; expired
epochs fail. Input/code hashes, bounded subprocess and existing manifests remain.

Outer output version14B.epoch-result.1 adds campaign/epoch/root/launch token,
wire-plan hash, execution-profile hash and partition count. Old v14A output has
no extra fields and retains version14A.1. Embedded scientific result/manifest
remain existing step14a.1 artifacts, with target experiment identity. The new
outer format is not accepted by old aggregate verifiers without migration.

The adapter is NOT a launch authorization or distributed lease. Future host must
resolve the real durable reservation, cancellation and lease before calling it;
new result verifier must pin these fields before publishing completion. No
queue/launcher is connected here. Test image/revision labels are synthetic local
provenance, not a published image. No IAM or deployed worker image changed.

Actual C# smoke executes64walks with max256segment steps, batch7, attempts2:
one-partition case and two sequential partitions with a shared local DB. All
three outputs report verified scalar203. This proves worker parameter/result
integration, not adaptive scheduling end-to-end or performance benefit.
