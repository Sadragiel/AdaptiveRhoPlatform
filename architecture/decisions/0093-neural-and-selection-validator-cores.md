# ADR0093: bounded neural parity and deterministic selection replay

2026-09-14. Local Step14B validator implementation; no AWS calls or new image.

scientific_neural_validator_v2.py accepts <=1MB ONNX, ten accepted contexts and
40accepted candidates. It never loads pickle/checkpoints or trains a network.
Pins the audited hidden8/opset18 graph, tensor shapes, operator edges/attributes
and input/output shapes by a structural SHA256 excluding learned tensor values.
Rejects external data, functions, sparse tensors, nonfinite parameters and changed
graphs before ONNX Runtime inference. Graph shape fingerprint:
9a81ee466c709641e050b2e4dd283ad4042b2e54ac9c8ed05819e8e4e21158c2.
Source fixture:scientific-H4xjzD/artifacts/training/accepted-model.onnx, modelhash
d2acc3eab7b4d41966d1b8d7d6c440c4e366453f6b039c39c76cdd6fbd672294.

Reconstructs numeric features from accepted candidates, computes normalization
using train rows only (sample std, correction1), compares embedded buffers, then
evaluates DeepSet affine/ReLU/pooling layers separately with NumPy on all40rows.
Checks ONNX CPU single-thread predictions and permutation invariance within2e-6.
Observed independent maximum error1.4901161193847656e-08, trainrows32. No guarantee
of independent BLAS libraries; this checks implementation parity, not scientific
superiority. Deadline callbacks surround bounded operations; native inference is
not forcibly interrupted, so deployment must also enforce a hard invocation cap.

scientific_selection_validator_v2.py verifies neural parity, first held-out context,
bounded settings, fixed authored baseline and then replays the existing accepted
selector. All six saved policy documents match, including policy hash, candidate,
executable walk seed, tag map, steps, feature flags and restart policy. Strict JSON
comparison distinguishes booleans from numbers. This deliberately reuses selector
implementation: reproducibility/lineage check, NOT independent policy algorithm.
Timing traces are not compared or treated as measurements from validation.

Fixtures: fixed model encoded in text for apply_patch and saved selection documents
from scientific-355Loc (same generation/model hashes). No original file modified.
13neural and9selection tests added. Full command (PYTHONPATH=python):
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`:
169PASS in5.04s, exit0. Saved-model and six-policy replay also passed read-only.

Limits: generation semantic acceptance and authenticated inputs are prerequisites.
These cores do not authenticate complete manifests themselves; they do not prove
optimizer history, best-seed metrics, NPZ dataset identity, timing or billing.
Full training metadata/artifact joins, reduction acceptance and Lambda/coordinator
composition still required before scientific cloud acceptance. Do not deploy these
partial functions as a complete six-stage Lambda. Published worker unchanged.
