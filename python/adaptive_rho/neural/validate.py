"""Independent artifact and ONNX parity validation for Step 08."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from adaptive_rho.numeric_validation import parity_error
from adaptive_rho.selection_rules import matching_selection_rules, validation_selection_key


def digest(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def validate(root: Path) -> dict:
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    expected_manifest = (root / "manifest.sha256").read_text(encoding="ascii").split()[0]
    if digest(root / "manifest.json") != expected_manifest:
        raise ValueError("model manifest hash mismatch")
    for name, record in manifest["artifacts"].items():
        path = root / name
        if digest(path) != record["sha256"] or path.stat().st_size != record["bytes"]:
            raise ValueError(f"artifact integrity failure: {name}")
    metadata = json.loads((root / "dataset-metadata.json").read_text(encoding="utf-8"))
    feature_names = metadata["step_feature_names"] + metadata["context_feature_names"]
    forbidden = ("validation_scalar", "exact_", "sampled_", "predicted_")
    if any(any(token in name for token in forbidden) for name in feature_names):
        raise ValueError("forbidden leakage feature present")
    split_contexts = {key: set(value) for key, value in metadata["split_contexts"].items()}
    if split_contexts["train"] & split_contexts["validation"] or split_contexts["train"] & split_contexts["test"] or split_contexts["validation"] & split_contexts["test"]:
        raise ValueError("context split leakage")
    metrics = json.loads((root / "metrics.json").read_text(encoding="utf-8"))
    rule = matching_selection_rules(manifest, metrics)
    keys = {seed: validation_selection_key(result["validation"], rule)
            for seed, result in metrics["seed_results"].items()}
    accepted = str(metrics["accepted_seed"])
    if accepted not in keys or keys[accepted] != min(keys.values()):
        raise ValueError("accepted seed differs from validation selection rule")
    if len(metrics["seed_results"]) < 3 or not metrics["replication_was_untouched_until_selection"]:
        raise ValueError("multi-seed or replication policy evidence missing")
    required_baselines = {"random", "mean", "cheap_rule", "linear_ridge", "random_forest"}
    if set(metrics["baselines"]["validation"]) != required_baselines:
        raise ValueError("baseline comparison is incomplete")
    fixture = json.loads((root / "onnx-parity-fixture.json").read_text(encoding="utf-8"))
    session = ort.InferenceSession(str(root / "accepted-model.onnx"), providers=["CPUExecutionProvider"])
    inputs = {"steps": np.asarray(fixture["steps"], dtype=np.float32),
              "mask": np.asarray(fixture["mask"], dtype=np.float32),
              "context": np.asarray(fixture["context"], dtype=np.float32)}
    actual = session.run(["score"], inputs)[0]
    expected = np.asarray(fixture["expected_score"], dtype=np.float32)
    maximum_error = parity_error(expected, actual, fixture["tolerance"])
    shuffled = inputs["steps"].copy()
    for row, mask in enumerate(inputs["mask"]):
        active = int(mask.sum())
        shuffled[row, :active] = shuffled[row, :active][::-1]
    shuffled_score = session.run(["score"], {**inputs, "steps": shuffled})[0]
    permutation_error = parity_error(actual, shuffled_score, 2e-6)
    return {"manifest_hash": expected_manifest, "artifacts": len(manifest["artifacts"]),
            "seeds": len(metrics["seed_results"]), "onnx_maximum_error": maximum_error,
            "onnx_permutation_error": permutation_error, "replication_contexts": len(split_contexts["test"])}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("artifact_root", type=Path)
    args = parser.parse_args()
    print(json.dumps(validate(args.artifact_root), sort_keys=True))


if __name__ == "__main__":
    main()
