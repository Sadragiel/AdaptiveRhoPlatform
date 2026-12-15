"""Bind actual generated/model/selection artifacts to an immutable pilot series.

Preparation only: no subprocess, network, credentials, deployment, or execution.
"""
from __future__ import annotations

import json
from pathlib import Path

from adaptive_rho.analysis.profile import validate_profile, profile_hash, series_plan
from adaptive_rho.selection.native_walk import executable_native_walk
from adaptive_rho.selection.selector import checked_manifest, checked_model, hard_validate
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256
from adaptive_rho.spectral.walk_v2 import WalkSemantics
from adaptive_rho.pilot.conversion import conversion_binding

POLICY = {"random_static": "random", "spectral_static": "sampled_oracle", "neural_static": "neural_only",
          "refined_static": "multi_criteria", "refined_adaptive": "multi_criteria"}


def checked_file(root: Path, relative: str, digest: str) -> Path:
    path = (root / relative).resolve(strict=True)
    if root.resolve() not in path.parents or file_sha256(path) != digest:
        raise ValueError("artifact escaped its root or failed integrity validation")
    return path


def prepare(profile: dict, project: Path, generation: Path, model: Path,
            selections: dict[int, Path], output: Path, *, labels: Path) -> dict:
    validate_profile(profile)
    project = project.resolve(strict=True)
    artifacts = project / "artifacts"
    generation, model, output, labels = (p.resolve() for p in (generation, model, output, labels))
    selections = {k: p.resolve() for k, p in selections.items()}
    for path in (generation, model, output, labels, *selections.values()):
        if artifacts not in path.parents:
            raise ValueError("pilot preparation paths must stay below project artifacts")
    if set(selections) != set(profile["r_values"]):
        raise ValueError("one selection manifest per declared r required")
    if output.exists():
        raise ValueError("immutable preparation output already exists; inspect before reuse")
    generated, generation_hash = checked_manifest(generation)
    _, model_manifest, model_hash = checked_model(model)
    metadata_entry = model_manifest["artifacts"]["dataset-metadata.json"]
    metadata = json.loads(checked_file(model, "dataset-metadata.json", metadata_entry["sha256"]).read_text())
    if metadata["candidate_manifest_hash"] != generation_hash:
        raise ValueError("model was not trained on this candidate dataset")
    label_manifest, label_hash = checked_manifest(labels)
    if (metadata["label_manifest_hash"] != label_hash or label_manifest.get("input_manifest_hash") != generation_hash or
            label_manifest.get("evaluator_version") != "step07.1"):
        raise ValueError("model/label/generation semantic ancestry mismatch")
    label_rows = {}
    for entry in label_manifest["entries"]:
        shard = checked_file(labels, entry["label_path"], entry["label_sha256"])
        records = [json.loads(line) for line in shard.read_text().splitlines() if line]
        if len(records) != entry["label_count"]:
            raise ValueError("label shard row count mismatch")
        for row in records:
            if row["candidate_id"] in label_rows or row.get("evaluator_version") != "step07.1" or row["exact_result"]["status"] != "ok":
                raise ValueError("duplicate, incompatible or incomplete exact label")
            label_rows[row["candidate_id"]] = row
    contexts, source_entries, candidates = [], {}, {}
    for entry in generated["entries"]:
        context = json.loads(checked_file(generation, entry["context_path"], entry["context_sha256"]).read_text())
        if int(context["root_seed"]) != profile["root_seed"] or context["model_mode"] not in ("weierstrass", "edwards_convertible"):
            raise ValueError("context seed/model mode differs from frozen profile")
        shard = checked_file(generation, entry["candidate_path"], entry["candidate_sha256"])
        rows = [json.loads(line) for line in shard.read_text().splitlines() if line]
        if not profile["minimum_field_bits"] <= int(context["modulus"]).bit_length() <= profile["maximum_field_bits"] or not profile["minimum_subgroup_bits"] <= int(context["subgroup_order"]).bit_length() <= profile["maximum_subgroup_bits"]:
            raise ValueError("context exceeds p/q profile bounds")
        if len(rows) != len(profile["r_values"])*profile["pool_size_per_context_per_r"]:
            raise ValueError("candidate pool differs from frozen profile")
        if any(sum(row["r"] == r for row in rows) != profile["pool_size_per_context_per_r"] for r in profile["r_values"]):
            raise ValueError("candidate pool is not balanced across declared r values")
        for row in rows:
            hard_validate(context, row, tuple(profile["r_values"]))
            if row["candidate_id"] in candidates:
                raise ValueError("duplicate candidate identity")
            candidates[row["candidate_id"]] = row
        contexts.append(context); source_entries[context["context_id"]] = entry
    if set(label_rows) != set(candidates):
        raise ValueError("labels must cover the exact candidate inventory")
    for key, candidate in candidates.items():
        label = label_rows[key]
        if any(candidate[k] != label[k] for k in ("context_id", "r", "split", "configuration_hash")):
            raise ValueError("candidate/label semantic binding mismatch")
    for split in ("train", "validation", "test"):
        group = [c for c in contexts if c["split"] == split]
        if not group or sum(c["model_mode"] == "edwards_convertible" for c in group)*2 != len(group):
            raise ValueError("pilot split must contain equal declared curve-model strata")
    selection_entries = {}
    for r, root in selections.items():
        manifest, digest = checked_manifest(root)
        if manifest["candidate_manifest_hash"] != generation_hash or manifest["model_manifest_hash"] != model_hash:
            raise ValueError("selection/model/generation lineage mismatch")
        selection_entries[r] = ({e["context_id"]: e for e in manifest["entries"]}, digest)
    units = series_plan(profile, contexts)
    context_by_id = {c["context_id"]: c for c in contexts}
    documents = {}
    for unit in units:
        context = context_by_id[unit["context_id"]]
        entries, selection_hash = selection_entries[unit["r"]]
        choice = entries[unit["context_id"]]["selections"][POLICY[unit["method"]]]
        selected_path = checked_file(selections[unit["r"]], choice["path"], choice["sha256"])
        selected = json.loads(selected_path.read_text())
        candidate = selected["candidate"]
        if candidate != candidates[candidate["candidate_id"]] or candidate["r"] != unit["r"]:
            raise ValueError("selected candidate is not the frozen candidate/r")
        old = selected["walk_configuration"]
        if old["partition"] != "tag_mod_r" or old["tag_mapping"] != list(range(unit["r"])) or any(
                old["feature_flags"][k] for k in ("negation_canonicalization", "non_backtracking", "short_cycle_bound")):
            raise ValueError("step07.1 selection cannot supply labels for changed walk semantics")
        semantics = WalkSemantics(mapping=tuple(range(unit["r"])))
        config = executable_native_walk(candidate, arithmetic_mode=unit["arithmetic_mode"], semantics=semantics)
        conversion = conversion_binding(next(c for c in contexts if c["context_id"] == unit["context_id"]), unit["arithmetic_mode"])
        native = {"schema_version": "pilot-policy.2", "configuration_hash": config["configuration_hash"],
                  "conversion": conversion, "conversion_sha256": None if conversion is None else conversion["sha256"],
                  "walk_configuration": config, "source_selection_sha256": choice["sha256"],
                  "source_evaluator": "step07.1", "executable_semantics": semantics.identity(),
                  "semantic_binding": "same_affine_point_transition_native_arithmetic_only"}
        policy_path = f'units/{unit["unit_id"]}/policy.json'
        documents[policy_path] = canonical_bytes(native, indent=2)
        output_relative = output.relative_to(project).as_posix()
        context_entry = source_entries[unit["context_id"]]
        unit["lineage"] = {"generation_manifest": generation_hash, "label_manifest": label_hash, "model_manifest": model_hash,
            "selection_manifest": selection_hash, "context_sha256": context_entry["context_sha256"],
            "source_selection_sha256": choice["sha256"], "native_policy_sha256": sha256(documents[policy_path]),
            "configuration_hash": config["configuration_hash"]}
        unit["requires_adaptive_session"] = unit["method"] == "refined_adaptive"
        # The same context/seed/bounded work is used by every paired method.
        unit["workload_hash"] = sha256(canonical_bytes({"context_sha256": context_entry["context_sha256"],
            "paired_seed": unit["paired_seed"], "walk_count": 128, "max_segment_steps": 1024,
            "logical_partitions": 2, "deadline_seconds": profile["unit_deadline_seconds"]}))
        settings = {"schema_version": "1.0.0", "runner_version": "pilot-unit.1", "experiment_id": unit["unit_id"],
            "context_path": (generation.relative_to(project)/context_entry["context_path"]).as_posix(),
            "selected_policy_path": output_relative+"/"+policy_path, "expected_policy_sha256": sha256(documents[policy_path]),
            "output_root": output_relative+f'/units/{unit["unit_id"]}/result', "worker_count": 1,
            "walk_count": 128, "distinguished_bits": 3, "max_segment_steps": 1024, "batch_size": 4,
            "queue_capacity": 8, "lease_milliseconds": 2000, "max_lease_attempts": 3,
            "durable_store": False, "paired_start_seed": unit["paired_seed"]}
        # WorkerCount=1 per admitted partition; host supplies the shared DP store
        # and two partition tickets. Calling the standalone runner is NOT AWS proof.
        settings_path = f'units/{unit["unit_id"]}/settings.json'
        documents[settings_path] = canonical_bytes(settings, indent=2)
        unit["settings_path"] = settings_path
        unit["settings_sha256"] = sha256(documents[settings_path])
    documents["series-plan.json"] = canonical_bytes(units, indent=2)
    documents["profile.json"] = canonical_bytes(profile, indent=2)
    documents["semantic-binding.json"] = canonical_bytes({"schema_version": "pilot-semantic-binding.1",
        "generation_manifest": generation_hash, "label_manifest": label_hash, "model_manifest": model_hash,
        "source_evaluator_version": "step07.1", "partition": "sha256_point_mod_r", "tag_mapping": "identity",
        "negation_canonicalization": False, "non_backtracking": False, "short_cycle_bound": 0,
        "compatibility": "native arithmetic preserves affine point transition; changed flags require new labels/model"}, indent=2)
    manifest = {"schema_version": "pilot-preparation.1", "profile_hash": profile_hash(profile),
                "status": "prepared_not_launched", "unit_count": len(units),
                "files": {name: sha256(data) for name, data in documents.items()},
                "pending": ["runtime image/code binding", "effective AWS permissions", "cost and launch approval"]}
    # Validate everything before the first write; exclusive files preserve lineage.
    output.mkdir(parents=True, exist_ok=False)
    for name, data in documents.items():
        path = output/name; path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(data)
    with (output/"manifest.json").open("xb") as stream:
        stream.write(canonical_bytes(manifest, indent=2))
    return manifest
