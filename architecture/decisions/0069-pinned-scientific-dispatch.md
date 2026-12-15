# ADR0069: immutable scientific dispatch record

2026-09-12, local-only. Pin cluster, task-definition revision, image digest,
code revision, original deadline and exact-version settings reference before
attaching a task. The settings object is stage-scoped, hash/size checked and
bounded to256KiB. Descriptor fields are strict; no arbitrary command field.

bindDispatch requires an active unlaunched reservation and checks image/deadline
against the campaign. Its insert-only transaction fences campaign revision and
input binding and requires no prior worker claim. Lost replies are reconciled
read-only; never overwrite or manufacture another reservation. inspectDispatch
checks canonical bytes, digest, scope and original input binding.

Bootstrap now reads dispatch from the store instead of accepting cluster,
task definition or deadline from its runtime argument. Runtime image and code
must match; settings bytes are checked and written exclusively to a local
stage-settings.json. The handler receives that path. Dispatch is rechecked
before claiming. Existing inputs and claim/lifecycle safeguards are preserved.

Settings are opaque at this storage boundary: the concrete scientific handler
must still validate its schema and workload bounds. The trusted deployment
configuration must restrict what the binder may pin. This record is not RunTask
authorization; task-role permissions, ECS sender and workflow approval remain.
Only the composed v2 bootstrap requires this new record. Low-level accounting
or historical local acceptance tests must not be mistaken for full dispatch.
