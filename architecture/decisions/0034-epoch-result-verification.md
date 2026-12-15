# ADR0034: explicit epoch result verification

2026-09-12. Pure local implementation; not a completion handler or deployment.

verifyEpochResult accepts input/output bytes plus independently trusted expected
plan/hash, root/token/partition, code/DLL/image and artifact hashes. Expectations
must come from pinned input/deployment and durable reservation, NOT copied from
the output being checked. It validates bounded bytes, strict outer field set,
all epoch identities and three embedded file checksums/canonical base64.

Embedded scientific result and manifest retain existing step14a.1 schema. They
must agree on experiment/config/policy/logical signature, result hash and complete
flag; context/curve/subgroup and worker_count1 are checked. Runtime JSON is hash
checked and parsed, not claimed to be validated performance statistics.

For a reported solution, scalar encoding/range and the input's validation_scalar
(if present) are checked. The return distinguishes reportedVerified from
knownAnswerMatched. Without a known answer this verifier does not independently
recompute the elliptic-curve equation; mathematical verification remains in the
trusted C# worker. Hash integrity is not authentication against privileged writers.
An unverified result cannot carry a scalar. Old output version is rejected by this
new verifier, while old verifiers remain unchanged.

This function does not read DynamoDB or grant admission, release capacity,
complete a lease or advance an epoch. The future result handler must obtain
expectations from the real reservation and combine verified output with fenced
completion/cancellation/lease checks in its transaction. A valid late artifact
is not automatic permission to accept it into an active epoch.

Test coverage includes foreign epoch/token/partition/image and extra fields,
inner corruption, wrong known scalar despite rehashed output/manifest, and false
verification shape. Real three-process C# smoke is now passed through this
verifier and asserts known-answer203 in each result. This remains independent
of the durable reservation fixture until the host path is composed.
