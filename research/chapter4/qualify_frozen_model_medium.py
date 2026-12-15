"""Measure target-range scorer behavior on a fixed, disjoint qualification cohort."""
from __future__ import annotations

import csv
import hashlib
import json
import math
from pathlib import Path
import sys
import time

ROOT = Path(__file__).parent
REPO = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(REPO / "scripts"), str(REPO / "python")]
import numpy as np
import onnxruntime as ort
from adaptive_rho.selection.selector import tensors
from adaptive_rho.spectral.evaluator import sampled_evaluate, shared_sample
from adaptive_rho.spectral.pipeline import canonical_bytes, derive_seed
from chapter4_local_workload import R, POOL, candidate_doc, certified_medium, context, finite_point, public_table
from verify_chapter4_local_series import reference_mul

out = ROOT / "local/medium-model-qualification"
out.mkdir(parents=True, exist_ok=True)
MODEL = REPO / "artifacts/research-to-report/20261207-chapter4-local-v1/chapter4-model-main/accepted-model.onnx"
MODEL_HASH = "70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65"
assert hashlib.sha256(MODEL.read_bytes()).hexdigest() == MODEL_HASH
SCHEMA = "chapter4-medium-frozen-model-qualification.1"
qualification = {}
for old in certified_medium():
    qualification.setdefault(int(old["subgroup_order"]).bit_length(), old)
assert sorted(qualification) == list(range(36, 41))
docs = []
for bits, base in sorted(qualification.items()):
    group, _ = context(base)
    for ordinal in range(10):
        identity = f"validation-medium-model-{bits}-{ordinal:02d}"
        doc = dict(base, context_id=identity, split="validation",
                   generator=finite_point(group, SCHEMA, identity + "/P"),
                   target=finite_point(group, SCHEMA, identity + "/Q"))
        for endpoint in ("generator", "target"):
            point = tuple(int(doc[endpoint][coord]) for coord in ("x", "y"))
            assert reference_mul(point, group.q, group.p, 1) is None
        docs.append(doc)
prereg = {
    "protocol": SCHEMA, "frozen_model_sha256": "sha256:" + MODEL_HASH, "contexts": docs,
    "candidate_pool": POOL, "r": R, "sample_size": 1024, "sample_repeats": 3,
    "metric": "reference sampled-gap top-1 and top-2 coverage among all three candidates",
    "failure_rule": "keep all records, missing eligible sampled gap receives no rank",
    "reference_semantics": "sampled proxy for feasibility screening, no exact-label or performance claim",
}
frozen = out / "qualification-inputs.json"
manifest = canonical_bytes(prereg)
if frozen.exists():
    assert frozen.read_bytes() == manifest
else:
    with frozen.open("xb") as f:
        f.write(manifest)
options = ort.SessionOptions()
options.intra_op_num_threads = options.inter_op_num_threads = 1
model = ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
rows = []
for doc in docs:
    ctx, target = context(doc)
    started = time.perf_counter_ns()
    pool = [public_table(ctx, target, j) for j in range(POOL)]
    candidate = [candidate_doc(steps, j) for j, steps in enumerate(pool)]
    steps, mask, features = tensors(doc, candidate)
    vector = model.run(["score"], {"steps": np.ascontiguousarray(steps[:, :32]),
                       "mask": np.ascontiguousarray(mask[:, :32]), "context": features})[0]
    assert vector.shape == (POOL,) and np.isfinite(vector).all()
    ranked = sorted(range(POOL), key=lambda j: (-float(vector[j]), j))
    sample = [shared_sample(ctx, R, 1024, derive_seed(20261208, SCHEMA, ctx.context_id, j)) for j in range(3)]
    reference = [sampled_evaluate(ctx, [t[0] for t in table], R, sample, 1e-10) for table in pool]
    eligible = [(result["sampled_spectral_gap_mean"], -j) for j, result in enumerate(reference)
                if result["status"] == "ok" and math.isfinite(result["sampled_spectral_gap_mean"])]
    best = -max(eligible)[1] if len(eligible) == POOL else None
    for candidate_id, item in enumerate(reference):
        rows.append({
            "context_id": ctx.context_id, "subgroup_bits": ctx.q.bit_length(), "candidate_id": candidate_id,
            "onnx_score": float(vector[candidate_id]), "onnx_rank": ranked.index(candidate_id) + 1,
            "reference_status": item["status"], "reference_sample_gap": item.get("sampled_spectral_gap_mean"),
            "reference_best": (best == candidate_id) if best is not None else "",
            "context_total_ns": time.perf_counter_ns() - started,
        })
assert len(rows) == 50 * POOL
with (out / "rank-readback.csv").open("w", encoding="utf-8", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
best_rows = [row for row in rows if row["reference_best"] is True]
summary = {"schema": SCHEMA, "contexts": 50, "onnx_finite_outputs": len(rows),
           "fully_rankable_sampled_references": len(best_rows),
           "reference_top1_captured": sum(row["onnx_rank"] == 1 for row in best_rows),
           "reference_top2_captured": sum(row["onnx_rank"] <= 2 for row in best_rows),
           "purview": "local screening, independent of main TEST cohort",
           "source_manifest": "sha256:" + hashlib.sha256(manifest).hexdigest()}
(out / "rank-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
print(json.dumps(summary))
