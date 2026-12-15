# ADR0094: bounded dataset, checkpoint, training bundle and reduction acceptance

2026-09-14. Local Step14B work only; no AWS calls, image publication, deployment,
new dataset generation, retraining, workflow or experiment execution.

## Implemented contracts

`scientific_dataset_validator_v2.py` reconstructs all 40 float32 feature/target
rows and identities from accepted generation and spectral inputs. Verifies the
32/4/4 context-grouped split and both embedded and external metadata against
host-supplied accepted generation/evaluation manifest hashes. NPZ input is <=1MB,
expanded content <=1MB, nine exact members with fixed shapes/dtypes and bounded
headers; no object arrays, pickle, extraction or arbitrary paths.

`scientific_checkpoint_validator_v2.py` compares three checkpoints to recorded
validation metrics and repeats best-seed selection. It reads bounded raw tensor
storages, never unpickles data.pkl or calls torch.load. The fixed storage layout
is checked against audited ONNX tensor shapes. Independent NumPy inference and
normalization checks are applied to each seed. Accepted checkpoint payload equals
the selected seed payload; accepted ONNX tensor bytes match that checkpoint.
Actual saved accepted seed is 29. The versioned producer tie rule treats Spearman
zero like None (`or -1`); this behavior is preserved for replay, not endorsed as
an improved scientific rule. Any correction requires versioning and remeasurement.

`scientific_training_validator_v2.py` composes dataset and checkpoint semantics
with the complete fixed 15-file training inventory (<=1MB per file, <=4MB total).
Checks inner manifest/checksum, artifact sizes/hashes, raw settings hash, canonical
settings hash, host-pinned source hash, accepted seed and lineage receipt. Neither
settings nor source identity is trusted merely because a worker reports it.
Host must derive/pin those identities from approved settings and image provenance.
Runtime, training-curve, dependency and parity-fixture files have their integrity
checked, but their assertions are not thereby independent measurements. Selection
metrics are recomputed; optimizer history and every reported baseline/test metric
are NOT independently verified. Receipt validation flags are not used as proof.

`scientific_reduction_validator_v2.py` reconstructs the exact allowed smoke report
from accepted execution, context, model and settings. Independently checks xG=Q,
joins report/receipt hashes, requires billing to remain null and disallows extra
claims/fields. Strict JSON comparisons reject numeric substitutes for booleans.
A host-owned cloud_execution_accepted flag is required for cloud reports; the host
must derive it from accepted execution and trusted STOPPED task observations, not
from an incoming worker report or untrusted event. This core cannot prove cloud
provenance itself, and exposes billing_verified=false.

## Evidence

Saved inputs: artifacts/step14b/scientific-H4xjzD/artifacts/training, unchanged.
Fixtures under python/tests/fixtures/scientific-{dataset,checkpoints,training}-v2
encode the same saved bytes as text. Training settings are from that workspace's
stage-settings.json. Dataset/checkpoint fixtures also reuse accepted generation
and model fixtures. No fixture is newly trained or generated.

Dataset hash: sha256:e825f4ecb83fa66983232978aa06d2d0cbc89bce931f0953b80fcf0938293a4b.
Model hash: sha256:d2acc3eab7b4d41966d1b8d7d6c440c4e366453f6b039c39c76cdd6fbd672294.

Command with PYTHONPATH=python:
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`
213 passed in 5.18s, exit0 (44 tests beyond ADR0093's 169).
Includes 15 dataset, 8 checkpoint, 13 reduction and 8 training-composition tests.
Tampered tensors/labels/identities, archive shapes/expansion/object types,
fabricated seed metrics, wrong accepted checkpoint, foreign manifests/settings,
incomplete files, forged cloud flags and unsupported report claims fail closed.

## Remaining integration (not a deployed acceptance service)

Full six-stage manifest/version/hash and accepted-ancestry joins, bounded Lambda
host/package with pinned validator identity, trusted coordinator composition and
response binding remain. The existing execution-only request boundary does not
automatically provide those guarantees for training or other stages. SDK read
timeouts/retries and hard invocation budget must complement cooperative deadlines.
Subsequent cloud publication/deployment/invocation requires separate scoped grants.
No frozen campaign settings or already-published worker image was modified here.
Overall Step14B remains IN_PROGRESS until live acceptance/failure/scale/cost gates.
