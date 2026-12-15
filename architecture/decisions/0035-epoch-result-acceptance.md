# ADR0035: pinned expectations and atomic result acceptance

2026-09-12. Local implementation only.

EpochResultStore.prepare validates and allowlists plan/root/token/partition,
input/code/DLL/image expectations and stores their canonical bytes/hash under
EXPECTED#token. An insert-only transaction checks current uncancelled root,
deadline/image, matching initial assignment and RESERVED slot without task ARN.
The host must prepare before dispatch; expectation changes are not retries.
The forthcoming versioned launcher must require this record before RunTask.

record loads the persisted expectation rather than accepting new expectations
from a result sender. It verifies actual bytes, known answer/provenance and a
versioned content-addressed artifact reference. A transaction checks root current
epoch/cancellation, slot identity/status, partition assignment and expectation
hash, then inserts VERIFIED_RESULT#token once. Conflicts and uncertain writes
propagate; inspect reconciles committed metadata. It does not download/reverify
artifact bytes; consumers needing that must retrieve the pinned artifact again.

The accepted record is NOT an ECS STOPPED claim, queue acknowledgement, lease
completion, callback delivery, epoch closure or capacity release. No counts or
budget are changed. RESERVED or STOPPED slots can submit a valid result before
the deadline. Initial insert-only assignment token is the current fence; retry
leases/generations are not implemented by this API and need explicit extension.
Worker attempts must not share an authorization token across replacement leases.

Artifact storage is a separate prior operation. The API validates reference and
provided bytes but does not prove remote S3 durability: real host must supply a
reference returned by the verified artifact transport, not invent version IDs.
The local fixture uses explicit synthetic references and preserves files locally.

Real local DB tests pin expectations before three real C# computations, verify
known203, reject cancelled acceptance, and race8deliveries for each result. One
write commits even though its response is lost; root accounting stays unchanged.
Restart recovers accepted records. Root/slot/assignment rows in the scientific
fixture are seeded synthetically: this is NOT yet an end-to-end admission-to-ECS
launch-to-lease-completion test. No cloud handler is enabled or deployed here.
