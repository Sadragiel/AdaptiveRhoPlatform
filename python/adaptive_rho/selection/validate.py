"""Independent fail-closed validation of Step 09 selection artifacts."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from adaptive_rho.selection.selector import (POLICIES, SelectorSettings, checked_manifest,
                                               checked_model, hard_validate, load_context_candidates)
from adaptive_rho.spectral.pipeline import file_sha256


def validate(config_path: Path, workspace: Path | None = None) -> dict:
    settings = SelectorSettings.load(config_path.resolve())
    root = workspace.resolve(strict=True) if workspace is not None else next(
        candidate for candidate in (config_path.resolve().parent, *config_path.resolve().parents)
        if (candidate / "AdaptiveRhoPlatform.sln").is_file())
    candidate_root, model_root, output = (root / settings.candidate_root, root / settings.model_root, root / settings.output_root)
    candidates_manifest, candidate_hash = checked_manifest(candidate_root)
    _, model_manifest, model_manifest_hash = checked_model(model_root)
    manifest, manifest_hash = checked_manifest(output)
    if manifest["candidate_manifest_hash"] != candidate_hash or manifest["model_manifest_hash"] != model_manifest_hash:
        raise ValueError("selector provenance hashes do not match current inputs")
    if manifest["model_sha256"] != model_manifest["artifacts"]["accepted-model.onnx"]["sha256"]:
        raise ValueError("selector model hash mismatch")
    if tuple(manifest["policies"]) != POLICIES or len(manifest["entries"]) != len(settings.context_indices):
        raise ValueError("policy set or context count mismatch")
    outputs = traces = 0
    for entry in manifest["entries"]:
        context, candidates = load_context_candidates(candidate_root, candidates_manifest, entry["context_index"])
        source = {item["candidate_id"]: item for item in candidates}
        trace_path = output / entry["trace_path"]
        if file_sha256(trace_path) != entry["trace_sha256"]:
            raise ValueError("decision trace hash mismatch")
        trace = json.loads(trace_path.read_text(encoding="utf-8"))
        if trace["authority_note"] != "neural scoring is experimental; sampled spectral refinement is authoritative":
            raise ValueError("neural limitation was lost from decision trace")
        if len(trace["candidates"]) + len(trace["invalid_candidates"]) != len(candidates):
            raise ValueError("decision trace does not account for every candidate")
        expected_unavailable = [] if settings.enable_exact_oracle else ["exact_oracle"]
        if trace["unavailable_policies"] != expected_unavailable:
            raise ValueError("exact-oracle availability does not match configuration")
        for policy, selection in entry["selections"].items():
            path = output / selection["path"]
            if file_sha256(path) != selection["sha256"]:
                raise ValueError("selected configuration hash mismatch")
            document = json.loads(path.read_text(encoding="utf-8"))
            if document["policy"] != policy or document["candidate"]["candidate_id"] != selection["candidate_id"]:
                raise ValueError("selected configuration identity mismatch")
            if document["configuration_hash"] != selection["configuration_hash"] or document["candidate"] != source[selection["candidate_id"]]:
                raise ValueError("selected candidate differs from immutable generated candidate")
            walk = document["walk_configuration"]
            if walk["configuration_hash"] != selection["configuration_hash"] or walk["candidate_id"] != selection["candidate_id"]:
                raise ValueError("executable walk identity mismatch")
            if walk["partition"] != "tag_mod_r" or walk["tag_mapping"] != list(range(walk["r"])):
                raise ValueError("executable walk partition contract mismatch")
            if len(walk["steps"]) != walk["r"]:
                raise ValueError("executable walk step count mismatch")
            hard_validate(context, document["candidate"], settings.allowed_r)
            outputs += 1
        required = set(POLICIES) - set(expected_unavailable)
        if set(entry["selections"]) != required:
            raise ValueError("required selection policy output is missing")
        traces += 1
    return {"manifest_hash": manifest_hash, "traces": traces, "policy_outputs": outputs,
            "exact_oracle_enabled": settings.enable_exact_oracle}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    args = parser.parse_args()
    print(json.dumps(validate(args.config), sort_keys=True))


if __name__ == "__main__":
    main()
