# ADR0090: independent bounded equation verifier and request boundary

2026-09-13. User approved local dedicated Python Lambda-validator architecture.
No Lambda resource, image build/push, IAM change or AWS invocation this turn.

scientific_semantic_validator_v2.py is dependency-free independent arithmetic:
canonical bounded decimal inputs, prime p/q<=4096, p>3, nonsingular short
Weierstrass curve, finite on-curve generator/target, subgroup membership, held-out
test context and two same-campaign/walk results. Each claimed solution recomputes
xG=Q using separate Python code (not imported producer/evaluator arithmetic).
At least one valid answer required; all successful answers must agree. Negative,
huge/noncanonical scalars and boolean-as-integer flags fail before expensive work.
This does not prove timing, walk statistics, selection optimality or full provenance.

scientific_validator_request_v2.py accepts execution stage ONLY, exact event keys,
host-pinned campaign/configuration, generation/execution content-addressed object
paths, non-null immutable versions, exact byte sizes/SHA256 (<=1MB each). Reader
must enforce bound while streaming; no bucket/credential/executable/callback in
event. Duplicate JSON keys and nonfinite JSON numbers rejected. Verdict includes
canonical request hash and both input hashes. Unsupported stages fail closed.
Coordinator must independently bind references to accepted ancestry and STOPPED
attempts. A correct arbitrary equation alone is not authority to accept a stage.

Verification:27new targeted pytest tests PASS,0.24s. In addition, read-only
application of pure verifier to actual stored two-process execution evidence
stage-store-c184c41e9feb4c42853993cf0eed19ec returned x=23,2partitions checked.
No experiment rerun. Transfer context selected by stored lineage hash. This
supports equation parity, NOT transport/role/entire pipeline acceptance.

Still required: semantic validators for generation/evaluation/training/selection/
reduction, full manifest/ancestry integration, Lambda host/read-only streaming S3
adapter, pinned deployed code identity in response, coordinator response checks,
deadline/budget/invocation accounting, local container packaging and tests.
No no-op success path or catch-and-accept fallback permitted. Full Lambda checker
is NOT complete; do not deploy or invoke partial execution-only API as six-stage
production validator. Existing 465infra tests were not rerun (TypeScript unchanged).

Follow-up: scientific_validator_s3_v2.py now implements an injected read-only S3
transport with host-owned bucket/ExpectedBucketOwner, explicit VersionId, exact
ContentLength/version/status checks, <=1MB streamed objects, one-byte overflow
detection, truncation detection, and stream close on success/failure. Cooperative
deadline checks surround reads; production SDK socket timeouts and retry disabling
remain host responsibilities (an in-flight read cannot be interrupted by this
callback). No client is constructed and no AWS call was made in these tests.
Request adapter remains responsible for exact campaign/content-addressed paths
and SHA256 integrity. This transport alone is not an authorization boundary.

Combined verification command: .venv/Scripts/python.exe -m pytest
python/tests/test_scientific_semantic_validator_v2.py
python/tests/test_scientific_validator_request_v2.py
python/tests/test_scientific_validator_s3_v2.py -q (PYTHONPATH=python).
Result:44 PASS in0.27s, exit0. Includes17 transport failure/success tests.
