# ADR0036: publish and verify artifact before accepting epoch result

2026-09-12. Local implementation; no cloud route enabled.

EpochResultPublisher composes the existing ArtifactTransport and EpochResultStore.
It snapshots bounded caller bytes, verifies scientific output against persisted
expectations, performs content-addressed conditional publication, reads back the
exact returned version, and only then requests transactional metadata acceptance.
The clock is sampled after storage I/O for the acceptance deadline. Current epoch,
cancellation and assignment conditions remain in the result-store transaction.

No exception is silently converted to success. A failed or uncertain upload does
not attempt database acceptance. A failed acceptance may leave an unreferenced
immutable object; this is intentionally safer than accepting a missing artifact.
No automated orphan deletion is introduced. Cancellation can race storage writes;
it is enforced at acceptance, not as a cross-service atomic upload prohibition.

Read-only reconcile loads accepted metadata, retrieves the exact artifact version,
revalidates bytes against persisted expectations, and compares all verification
fields. It never uploads or repeats acceptance. It can report a historical result
after cancellation/deadline, but cannot authorize a new task or release capacity.
Publication retry remains an explicit caller decision: the transport handles
conditional-existing-object responses, not arbitrary uncertain service errors.

This is initial assignment result publication, not queue acknowledgement, lease
completion, callback delivery, task termination or continued epoch scheduling.
The versioned launcher remains disconnected. No change to legacy 14A routes.

Tests use real ArtifactTransport and result-store code with S3 SDK doubles; the
scientific harness also uses real local DynamoDB and three real C# processes.
Memory-backed S3 versions are synthetic. DynamoDB restart tests recover metadata
only; they do not prove persistence of the in-memory object store across restart.
Actual S3 durability/integration requires separately approved live validation.
