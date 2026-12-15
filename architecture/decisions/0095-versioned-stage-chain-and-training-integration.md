# ADR0095: authenticated stage-chain materialization and training integration

2026-09-14. Local Step14B implementation; no cloud actions authorized or taken.

## Contract

scientific_manifest_validator_v2.load_stage_chain reads ordered generation through
proposed-stage manifests with explicit versions and content hashes. The trusted
host supplies predecessor references from accepted completion records and image
digests from the frozen campaign registration, not from worker-provided fields.
The final reference is proposed/unaccepted; only predecessors must already be
accepted. check_accepted must also verify the same live campaign revision before
and after reads. The eventual coordinator commit still needs its transaction fence.

Mirrors the existing StageManifestV2 identity, dependency order, namespace and
file contracts. This bounded validator profile is stricter than the general
100MB transport: <=6 manifests, <=262144 bytes per manifest, <=64 files per stage,
<=1MB per file and <=16MB combined declared file bytes. Unknown fields, duplicate
JSON keys, path traversal/Windows aliases, null/latest versions, non-integer sizes,
foreign namespaces/images and changed dependencies fail closed. All manifest
budgets are checked before any file body is read. No files are extracted to disk.
These bounds are local design constraints, not new paid campaign authorization.

versioned_reader retains exact-length default behavior and adds explicit capped
mode for manifests whose size is not in StageArtifactV2. It still verifies owner,
version, HTTP status, declared ContentLength, bounded streaming and final length,
and closes bodies on errors. It does not create an SDK client or retry on failure.

scientific_training_chain_v2 composes the real reader/manifest boundary with the
existing training semantic validator. Joins accepted inner generation/evaluation
manifests by hash; reads ten ordered contexts, forty candidates and forty labels;
checks inner content hashes and context membership; then validates NPZ, metadata,
checkpoint selection, ONNX and complete training artifact manifest/receipt.
Accepted predecessors are rechecked after numerical validation as well as reads.

## Verification

Full Python suite: 231 passed in 5.76s, exit0 (18 new tests).
Command with PYTHONPATH=python:
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`.
Six-stage synthetic transport test uses the actual bounded S3 reader with an
in-memory S3 client; this is NOT AWS evidence. Real saved generation/evaluation/
training files pass the complete training chain and reproduce accepted seed29,
40 rows. Source: artifacts/step14b/scientific-H4xjzD/artifacts, unchanged.
The new small compressed/base64 fixture copies generation/evaluation bytes only;
test code reads archive entries into memory without extraction or regeneration.
Outer versioned S3 manifests are test wrappers, not claims of cloud publication.

Negative tests cover image/ancestor/version/path/size substitutions, corruption,
accepted-state change, denied accepted lookup, reordered context entries, changed
inner manifest links and wrong accepted checkpoint despite rehashed outer objects.

## Remaining work

This is a complete local training-chain vertical path, not a six-stage semantic
Lambda deployment. Other stage semantics still require equivalent host wiring;
actual accepted-record lookup, Lambda packaging, pinned request/response binding,
coordinator integration and live acceptance remain. Host callbacks are trusted
dependencies and tests cannot prove IAM or real stopped-task provenance. No cloud
rights, frozen settings, published images or historical project files changed.
