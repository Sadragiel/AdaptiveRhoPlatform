# ADR0052: compose completion evidence with workflow binding

2026-09-12. Local read-only candidate construction, no deployment or callback.

Run workflow binding inspection, full partition artifact reconciliation, then
workflow binding inspection again with a fresh clock. Require byte-equal binding
descriptors, matching evidence scope/hash and allReservationsStopped=true. Check
time again after the final database reads. Return canonical candidate JSON with
its SHA256; the callback secret is never included.

Unlike general result inspection, candidate construction rejects still-reserved
resources. Results may be available earlier without making completion eligible.
Registry, transition, metadata and artifact validation use the existing helpers;
there is no parallel relaxed validator.

Limit: these are sequential observations. The result is NOT an atomic completion
claim and does not authorize callback delivery. Concurrent changes after the last
read remain possible. Next persistence layer must conditionally bind the exact
root/epoch, callback, active metadata and stopped assignments to immutable result
references and reject duplicate claims. Callback delivery and ambiguous-response
reconciliation remain separate. No exactly-once external effect is claimed.
