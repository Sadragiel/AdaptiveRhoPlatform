"""Pilot-only mathematical stage adapter for a materialized task workspace.

The trusted host must pin profile/settings/input versions, enforce CPU/memory
and wall deadlines, and validate receipts before callbacks. No AWS, dispatch,
funding, or acceptance authority lives in this process. Old smoke guards remain.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from adaptive_rho.analysis.profile import profile_hash
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot.rehearsal import exclusive, inventory
from adaptive_rho.pilot.materialize import checked_file
from adaptive_rho.selection.selector import checked_manifest, checked_model, hard_validate
from adaptive_rho.spectral.pipeline import file_sha256


def validate_generation(profile: dict, root: Path) -> dict:
    manifest, digest = checked_manifest(root)
    if manifest.get("generator_version") != "pilot-contexts.1" or len(manifest["entries"]) != profile["context_count"]:
        raise ValueError("pilot generation identity/count mismatch")
    count = 0
    contexts = set()
    candidate_ids = set()
    splits = {s: [] for s in ("train", "validation", "test")}
    for entry in manifest["entries"]:
        context = json.loads(checked_file(root, entry["context_path"], entry["context_sha256"]).read_text())
        rows = [json.loads(line) for line in checked_file(root, entry["candidate_path"], entry["candidate_sha256"]).read_text().splitlines() if line]
        if context["context_id"] in contexts or int(context["root_seed"]) != profile["root_seed"]:
            raise ValueError("duplicate/wrong-seed context")
        contexts.add(context["context_id"])
        if not profile["minimum_field_bits"] <= int(context["modulus"]).bit_length() <= profile["maximum_field_bits"] or not profile["minimum_subgroup_bits"] <= int(context["subgroup_order"]).bit_length() <= profile["maximum_subgroup_bits"]:
            raise ValueError("context outside approved p/q bounds")
        if context["split"] not in splits or context["model_mode"] not in ("weierstrass", "edwards_convertible"):
            raise ValueError("unsupported split/model stratum")
        splits[context["split"]].append(context["model_mode"])
        if len(rows) != len(profile["r_values"])*profile["pool_size_per_context_per_r"] or any(
                sum(row["r"] == r for row in rows) != profile["pool_size_per_context_per_r"] for r in profile["r_values"]):
            raise ValueError("candidate pool outside approved envelope")
        for row in rows:
            hard_validate(context, row, tuple(profile["r_values"]))
            if row["candidate_id"] in candidate_ids or row["split"] != context["split"]:
                raise ValueError("duplicate candidate or split leakage")
            candidate_ids.add(row["candidate_id"])
        count += len(rows)
    for split, divisor in (("train", 3), ("validation", 1), ("test", 1)):
        values = splits[split]
        if len(values) != profile["context_count"]*divisor//5 or values.count("weierstrass")*2 != len(values):
            raise ValueError("grouped stratified split mismatch")
    if manifest["candidate_rows"] != count:
        raise ValueError("generation manifest count mismatch")
    return {"manifest_sha256": digest, "candidate_rows": count}


def run(workspace: Path, profile: dict, expected_profile_hash: str, experiment_id: str, stage: str) -> dict:
    if profile_hash(profile) != expected_profile_hash:
        raise ValueError("frozen pilot profile hash mismatch")
    workspace = workspace.resolve(strict=True)
    compiled = compile_settings(profile, "artifacts/pilot", experiment_id)
    root = workspace/"artifacts/pilot"
    # The host materializes generation here, not the legacy smoke directory.
    if root.is_symlink() or not root.is_dir() or (workspace/"artifacts").is_symlink():
        raise ValueError("pilot workspace missing/linked")
    if stage not in ("generation", "evaluation", "training", *["selection-r"+str(r) for r in profile["r_values"]]):
        raise ValueError("unsupported pilot stage")
    def enforce_storage():
        files = inventory(root)
        if sum((root/name).stat().st_size for name in files) > profile["maximum_artifact_bytes"]:
            raise ValueError("pilot workspace storage envelope exceeded")
    enforce_storage()
    inputs = [root/"generation"]
    if stage == "training":
        inputs.append(root/"labels")
    if stage.startswith("selection-r"):
        inputs.append(root/"model")
    before = {p.name: inventory(p) for p in inputs}
    if any(not files for files in before.values()):
        raise ValueError("missing stage inputs")
    generation = validate_generation(profile, root/"generation")
    generation_manifest, _ = checked_manifest(root/"generation")
    if generation_manifest["experiment_id"] != experiment_id:
        raise ValueError("generation experiment identity mismatch")
    if stage == "training":
        manifest, _ = checked_manifest(root/"labels")
        if manifest.get("evaluator_version") != "step07.1" or manifest["input_manifest_hash"] != generation["manifest_sha256"]:
            raise ValueError("incompatible labels for pilot training")
        for entry in manifest["entries"]:
            checked_file(root/"labels", entry["label_path"], entry["label_sha256"])
    if stage.startswith("selection-r"):
        # Model completion is its own schema/artifact/parity contract, not the
        # candidate/label manifest's `complete` field.
        manifest, _ = checked_manifest(root/"model", require_complete=False)
        for name, entry in manifest["artifacts"].items():
            checked_file(root/"model", name, entry["sha256"])
        checked_model(root/"model")
    receipt_path = root/(stage+"-receipt.json")
    intent_path = root/(stage+"-intent.json")
    if receipt_path.exists() or intent_path.exists():
        raise ValueError("existing stage intent/result requires host reconciliation; no redispatch")
    settings = compiled["selections"][stage.removeprefix("selection-r")] if stage.startswith("selection-r") else compiled[stage]
    configuration = root/(stage+"-settings.json")
    if configuration.exists():
        if json.loads(configuration.read_text()) != settings:
            raise ValueError("settings differ from compiled frozen profile")
    else:
        exclusive(configuration, settings)
    if stage != "generation" and (workspace/settings["output_root"]).exists():
        raise ValueError("output already exists; fresh bounded attempt required")
    exclusive(intent_path, {"profile_hash": expected_profile_hash, "stage": stage,
                            "settings_sha256": file_sha256(configuration), "inputs": before})
    if stage == "generation":
        result = generation
    elif stage == "evaluation":
        from adaptive_rho.spectral.pipeline import SpectralSettings, run as evaluate
        result = evaluate(SpectralSettings.load(configuration), workspace)
    elif stage == "training":
        import torch
        if torch.cuda.is_available():
            raise ValueError("pilot runtime is CPU-only")
        torch.set_num_threads(1)
        from adaptive_rho.neural.train import TrainingSettings, run as train
        from adaptive_rho.neural.validate import validate
        result = train(TrainingSettings.load(configuration), workspace)
        result["model_validation"] = validate(workspace/settings["output_root"])
    else:
        from adaptive_rho.selection.selector import SelectorSettings, run as select
        result = select(SelectorSettings.load(configuration), workspace)
    if before != {p.name: inventory(p) for p in inputs}:
        raise ValueError("materialized inputs changed during stage")
    enforce_storage()
    receipt = {"schema_version": "pilot-stage-receipt.1", "stage": stage, "profile_hash": expected_profile_hash,
               "settings_sha256": file_sha256(configuration), "inputs": before, "result": result,
               "outputs": inventory(workspace/settings["output_root"]), "host_acceptance_required": True}
    exclusive(receipt_path, receipt)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--profile", required=True, type=Path)
    parser.add_argument("--profile-hash", required=True)
    parser.add_argument("--experiment-id", required=True)
    parser.add_argument("--stage", required=True)
    args = parser.parse_args()
    print(json.dumps(run(args.workspace, json.loads(args.profile.read_text()), args.profile_hash,
                         args.experiment_id, args.stage), sort_keys=True))


if __name__ == "__main__":
    main()
