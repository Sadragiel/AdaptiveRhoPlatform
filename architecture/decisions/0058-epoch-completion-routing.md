# ADR0058: explicit epoch completion/readiness route

2026-09-12. Implemented locally; deployment not authorized.

ExecutionCoordinator now routes admissions carrying epoch_current or
epoch_completion to an explicit epoch adapter before legacy lease/result handling,
including delivered callbacks. Missing adapter fails closed. Capture does not
overwrite the original callback token when an epoch is active. Non-epoch work
keeps the legacy path, with an admission read before the delivered fast path.

EpochCompletionRoute resolves validated registry/transition identities and uses
the existing result/input/publication dependencies. Polling validates assignments,
slots and any present accepted results. Incomplete results or nonzero capacity
produce a scoped heartbeat after fresh binding/deadline checks. Ready work enters
the resumable completion coordinator; committed decisions enter recovery directly.

coordinatorRuntime constructs this adapter with bounded standard SDK clients.
This is source wiring only, not deployment. It does not launch or replace epoch
workers, activate controller decisions, or reinterpret old result bundles.
Malformed state and cancellation errors propagate; they are not swallowed as
pending. The standalone watchdog and remaining scheduling integration retain
their own responsibilities and acceptance gates.
