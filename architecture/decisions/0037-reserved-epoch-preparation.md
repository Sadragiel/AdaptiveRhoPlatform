# ADR0037: derive execution expectations from durable epoch reservation

2026-09-12. Local-only trusted-host composition; no ECS dispatch API.

EpochLaunchPreparation resolves the actual target transition, original root
binding and partition reservation. It refuses foreign tokens, attached/stopped
slots, reservation ages outside0..60seconds, changed wire identity, cancelled
roots and inconsistent reserved budget. It derives plan/root/partition/image
expectations rather than accepting these identities as caller-supplied metadata.
Input bytes are copied before awaits. Code revision and DLL digest come from the
trusted reviewed host runtime; they must never originate from a result sender.

The existing result-store insert-only transaction rechecks current root, slot
and partition assignment before pinning expectations. It adds no task start,
budget debit, lease, queue message or ECS request. Uncertain writes propagate;
inspectionExpectation can recover the pinned record without writing it again.

This record is preparation, NOT reusable launch authorization. The forthcoming
dispatcher must recheck deadline, watchdog, cancellation and reservation age,
pin/retrieve an immutable input artifact, and preserve a stable request/client
token. The age check here is a point-in-time host check, not an ECS dispatch fence.
No retry generation, callback completion or STOPPED/capacity release is added.

Local integration now uses a real selected policy in the admission/transition/
reservation fixture. Eight concurrent preparations produce one committed record
despite simulated lost responses; a later DB restart recovers it. No parity
example is modified: runtime fixture decision profile hashes are recomputed for
the real policy and remain synthetic controller inputs, not a new C# parity run.
The separate three-process scientific fixture still has synthetic root/slots;
preparation and scientific execution are not yet one end-to-end dispatch path.
