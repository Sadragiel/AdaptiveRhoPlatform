"""Pure compiler from a frozen pilot profile to existing mathematical handlers.

No deployment, task dispatch, or permission bypass. Hosts must separately bind
these settings to their approved pilot identity, deadline and resource envelope.
"""
from __future__ import annotations

import re
from pathlib import PurePosixPath

from adaptive_rho.analysis.profile import validate_profile, profile_hash


def compile_settings(profile: dict, artifact_root: str, experiment_id: str) -> dict:
    validate_profile(profile)
    path = PurePosixPath(artifact_root)
    if (not isinstance(artifact_root, str) or "\\" in artifact_root or ":" in artifact_root or
            path.is_absolute() or ".." in path.parts or len(path.parts) < 2 or path.parts[0] != "artifacts" or
            path.as_posix() != artifact_root):
        raise ValueError("canonical artifact-relative root required")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", experiment_id):
        raise ValueError("bounded experiment identity required")
    shared = {"schema_version": "1.0.0", "experiment_id": experiment_id, "root_seed": profile["root_seed"]}
    generation = {**shared, "generator_version": "pilot-contexts.1", **{k: profile[k] for k in
        ("context_count", "minimum_field_bits", "maximum_field_bits", "minimum_subgroup_bits",
         "maximum_subgroup_bits", "r_values", "pool_size_per_context_per_r")},
        "context_mode": "mixed", "families": ["random", "structured"],
        "reject_inverse_pairs": True, "short_cycle_bound": 0, "output_root": artifact_root+"/generation"}
    evaluation = {**shared, "evaluator_version": "step07.1", "input_root": generation["output_root"],
        "output_root": artifact_root+"/labels", "exact_max_subgroup_order": 8192,
        "sample_counts": [128, 512], "repeats": 2, "confidence_half_width": .1, "top_k": 2,
        "numerical_tolerance": 1e-10, "tag_function": "sha256_point_mod_r", "tag_mapping": "identity"}
    training = {**shared, "trainer_version": "step08.1", "candidate_root": generation["output_root"],
        "label_root": evaluation["output_root"], "output_root": artifact_root+"/model", "hidden_size": 16,
        "epochs": profile["epochs"], "patience": min(5, profile["epochs"]), "learning_rate": .002,
        "weight_decay": .0001, "ranking_weight": .15, "ranking_temperature": .05,
        "seeds": profile["train_seeds"], "top_k": 2, "onnx_tolerance": 1e-5}
    # pilot-contexts.1 assigns each consecutive block of 20 as 12/4/4.
    test_indices = [i for i in range(profile["context_count"]) if i % 20 >= 16]
    selections = {}
    for r in profile["r_values"]:
        selections[str(r)] = {**shared, "selector_version": "step09.1", "candidate_root": generation["output_root"],
            "model_root": training["output_root"], "output_root": artifact_root+f"/selection-r{r}",
            "context_indices": test_indices, "allowed_r": [r], "neural_top_k": 2, "tie_tolerance": 1e-6,
            "sample_counts": [128, 512], "sample_repeats": 2, "confidence_half_width": .1,
            "exact_max_subgroup_order": 8192, "enable_exact_oracle": True, "probe_steps": 0, "probe_repeats": 0,
            "hand_authored_candidate_ids": [f'cand-{profile["root_seed"]:016x}-{i:06d}-r{r:02d}-000001' for i in test_indices],
            "weights": {"spectral": 1, "entropy": 0, "short_cycle": 0, "arithmetic": 0, "uncertainty": 0, "probe": 0}}
    identity=profile_hash(profile)
    execution={"schema_version":"pilot-execution-settings.1","experiment_id":experiment_id,
               "profile_hash":identity,"shard_count":2,"unit_deadline_seconds":profile["unit_deadline_seconds"],
               "maximum_units":profile["context_count"]//5*len(profile["solver_seeds"])*len(profile["r_values"])*5+8,
               "output_root":artifact_root+"/execution"}
    reduction={"schema_version":"pilot-reduction-settings.1","experiment_id":experiment_id,
               "profile_hash":identity,"expected_shards":2,"output_root":artifact_root+"/reduction"}
    return {"schema_version": "pilot-stage-settings.1", "profile_hash": identity,
            "generation": generation, "evaluation": evaluation, "training": training, "selections": selections,
            "execution":execution,"reduction":reduction}
