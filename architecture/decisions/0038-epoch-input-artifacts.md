# ADR0038: immutable input artifact per prepared assignment

2026-09-12. Local-only composition; deployed routes unchanged.

EpochInputArtifacts verifies caller bytes against the persisted expected input,
publishes through ArtifactTransport with a conditional content-addressed write,
reads back the exact version and pins it via EpochResultStore.pinInput. The
insert-only PINNED_INPUT record contains canonical allowlisted reference fields,
reference hash and expectation hash. The transaction checks current root/epoch,
cancellation, assignment token, RESERVED unattached slot and expectation hash.
The acceptance clock is sampled after storage I/O. No counters are changed.

load retrieves that pinned version and verifies bytes/provenance again. It is
read-only and permits historical inspection; it is NOT dispatch authorization.
The actual dispatcher must still validate fresh age/deadline/watchdog/cancellation,
network/task definition and stable request identity. No lease or callback handling
is introduced here. Existing prepared records without PINNED_INPUT are not ready
for future versioned dispatch, but retain their previous diagnostic semantics.

Errors and uncertain responses propagate without blind retry. An unreferenced
object can remain after cancellation or failed pin; no automatic deletion. Two
logical partitions may pin the same content-addressed input version, while each
assignment has its own insert-only reference and authorization token.

Tests use actual ArtifactTransport with an in-memory S3 SDK double, actual local
DynamoDB and real C# workers consuming reloaded input. SDK double versions are
synthetic, not evidence of S3 durability. DB restart recovers pinned metadata,
not the in-memory object bytes. Separate local output files remain preserved.
