# ADR0032: target epoch initial partition reservation

2026-09-12. Local only; not deployed or connected to a launcher.

EpochReservation resolves the accepted initial transition and immutable root
binding. It validates the root envelope/rates/month/deadline, then atomically:

- pins transition hash and target wire identity;
- checks fresh independent watchdog health;
- increments existing global active capacity (ceiling2);
- increments original root starts/active, under target desired concurrency and
  unchanged campaign maximum starts, cancellation, pointer and reserved-cost checks;
- creates a version14B.epoch-slot.1 LAUNCH row under the original root;
- creates insert-only version14B.epoch-assignment.1 partition-to-token mapping.

New target experiment/config/epoch identity is explicit in the slot; the accounting
root does not change. No target ADMISSION or MONTH debit is created. Two logical
partitions may execute serially when desired_workers=1. Duplicate initial
assignment loses its transaction and cannot consume another start. After uncertain
response, inspect resolves the durable assignment; never refund/reset the slot.

This is INITIAL assignment only, not retry/fence generation after failed work.
Mappings remain insert-only even after STOPPED; completion and replacement need
the forthcoming result-aware scheduler/lease contract. This implementation does
not release, launch, send messages or remove the old drain barrier.

Compatibility guard: BoundedLauncher rejects slots with a version or epoch_id
before any ECS request, rather than accidentally launching new work with the old
root's configuration. Existing unversioned slots retain prior behavior. Updated
guard must ship with the new route; no new slots should be written in AWS before
the complete versioned launcher/worker/reconciler/result path is reviewed.

Proof: real local DB eight-way same-partition race with response loss commits
once; root/global active1/starts1 persist after restart. A second partition cannot
reserve concurrently under desired_workers1. The retained local slot is RESERVED
without an ECS task; this is a fault/recovery fixture, not a live outstanding task.
