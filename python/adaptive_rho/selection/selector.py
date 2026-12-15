"""Step 09 deterministic hierarchical selector.

The neural model is an experimental cheap-stage policy. Sampled spectral
evaluation is authoritative for the default multi-criteria policy and exact
evaluation is an explicitly labelled small-regime oracle only.
"""

from __future__ import annotations

import argparse
import copy
from dataclasses import asdict, dataclass
import hashlib
import json
import math
from pathlib import Path
import time

import numpy as np
import onnxruntime as ort

from adaptive_rho.spectral.evaluator import (CurveContext, add, candidate_increments,
                                              exact_evaluate, multiply, sampled_evaluate,
                                              shared_sample, tag)
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, derive_seed, file_sha256, sha256
from adaptive_rho.selection_rules import finite_number, matching_selection_rules
from adaptive_rho.numeric_validation import finite_array

POLICIES = ("random", "hand_authored", "neural_only", "sampled_oracle", "exact_oracle", "multi_criteria")
STEP_FEATURES = ("alpha_over_q", "beta_over_q", "x_over_p", "y_over_p")
CONTEXT_FEATURES = ("field_bits_over_20", "subgroup_bits_over_20", "r_is_8", "r_is_16",
                    "r_is_32", "r_is_64", "family_is_random", "model_is_edwards_convertible")


class SelectionEvaluationError(ValueError):
    """Unusable selection stage with the complete evaluated shortlist history."""

    def __init__(self, level: int, rows: list[dict]):
        self.level = level
        self.diagnostics = [{"candidate_id": row["candidate_id"],
                             "evaluation_history": copy.deepcopy(row["evaluation_history"]),
                             "refinement_outcome": copy.deepcopy(row.get("refinement_outcome"))}
                            for row in rows]
        phase = "primary evaluation" if level == 0 else "refinement"
        super().__init__(f"sampled {phase} level {level} produced no usable candidate: "
                         + json.dumps(self.diagnostics, sort_keys=True))


def record_evaluation(row: dict, evaluation: dict, level: int, sample_count: int) -> None:
    row["sampled"] = evaluation
    row.setdefault("evaluation_history", []).append(
        {"level": level, "sample_count": sample_count, "evaluation": copy.deepcopy(evaluation)})
    if evaluation["status"] not in ("ok", "partial_failure"):
        row["refinement_failure"] = {"level": level, "sample_count": sample_count,
                                     "evaluation": copy.deepcopy(evaluation)}
        row.setdefault("refinement_outcome", {"level": level, "reason": "evaluation_unusable",
                                              "status": evaluation["status"]})


@dataclass(frozen=True)
class SelectorSettings:
    schema_version: str
    selector_version: str
    experiment_id: str
    root_seed: int
    candidate_root: str
    model_root: str
    output_root: str
    context_indices: tuple[int, ...]
    allowed_r: tuple[int, ...]
    neural_top_k: int
    tie_tolerance: float
    sample_counts: tuple[int, ...]
    sample_repeats: int
    confidence_half_width: float
    exact_max_subgroup_order: int
    enable_exact_oracle: bool
    probe_steps: int
    probe_repeats: int
    hand_authored_candidate_ids: tuple[str, ...]
    weights: dict[str, float]

    @classmethod
    def load(cls, path: Path) -> "SelectorSettings":
        raw = json.loads(path.read_text(encoding="utf-8"))
        expected = set(cls.__dataclass_fields__)
        if set(raw) != expected:
            raise ValueError(f"selector config mismatch; unknown={sorted(set(raw)-expected)}, missing={sorted(expected-set(raw))}")
        for name in ("context_indices", "allowed_r", "sample_counts", "hand_authored_candidate_ids"):
            raw[name] = tuple(raw[name])
        return cls(**raw).validate()

    def validate(self) -> "SelectorSettings":
        for name in ("root_seed", "neural_top_k", "sample_repeats", "exact_max_subgroup_order", "probe_steps", "probe_repeats"):
            if type(getattr(self, name)) is not int:
                raise ValueError(f"{name} must be an integer")
        if not self.sample_counts or any(type(value) is not int for value in self.sample_counts):
            raise ValueError("sample_counts must contain integers")
        if any(type(value) is not int for value in (*self.allowed_r, *self.context_indices)):
            raise ValueError("allowed_r and context_indices must contain integers")
        for name in ("tie_tolerance", "confidence_half_width"):
            finite_number(getattr(self, name), name)
        for name, value in self.weights.items():
            finite_number(value, f"weight {name}")
        finite_number(sum(self.weights.values()), "weight sum")
        if self.schema_version != "1.0.0" or self.selector_version != "step09.1":
            raise ValueError("unsupported selector version")
        if not self.context_indices or len(set(self.context_indices)) != len(self.context_indices):
            raise ValueError("context_indices must be unique and nonempty")
        if tuple(sorted(set(self.allowed_r))) != self.allowed_r or any(r not in (8, 16, 32, 64) for r in self.allowed_r):
            raise ValueError("allowed_r must be a sorted unique subset of 8,16,32,64")
        if self.neural_top_k < 1 or self.tie_tolerance < 0 or self.sample_repeats < 2:
            raise ValueError("invalid shortlist or uncertainty settings")
        if tuple(sorted(set(self.sample_counts))) != self.sample_counts or min(self.sample_counts) < 32:
            raise ValueError("sample_counts must be unique, increasing, and at least 32")
        if not 0 < self.confidence_half_width < 1 or self.exact_max_subgroup_order < 2:
            raise ValueError("invalid spectral limits")
        if self.probe_steps < 0 or self.probe_repeats < 0 or bool(self.probe_steps) != bool(self.probe_repeats):
            raise ValueError("probe_steps and probe_repeats must both be zero or positive")
        if set(self.weights) != {"spectral", "entropy", "short_cycle", "arithmetic", "uncertainty", "probe"}:
            raise ValueError("multi-criteria weights are incomplete")
        if any(value < 0 for value in self.weights.values()) or sum(self.weights.values()) <= 0:
            raise ValueError("multi-criteria weights must be nonnegative and nonzero")
        for value in (self.candidate_root, self.model_root, self.output_root):
            item = Path(value)
            if item.is_absolute() or ".." in item.parts or not item.parts or item.parts[0] != "artifacts":
                raise ValueError("selector paths must remain below artifacts/")
        return self


def checked_manifest(root: Path, require_complete: bool = True) -> tuple[dict, str]:
    manifest_path = root / "manifest.json"
    expected_path = root / "manifest.sha256"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    actual = file_sha256(manifest_path)
    if expected_path.is_file():
        expected = expected_path.read_text(encoding="ascii").split()[0]
        if expected != actual:
            raise ValueError(f"manifest hash mismatch at {root}")
    if require_complete and manifest.get("complete") is not True:
        raise ValueError(f"incomplete manifest at {root}")
    return manifest, actual


def checked_model(model_root: Path) -> tuple[Path, dict, str]:
    manifest_path = model_root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != "1.0.0" or manifest.get("trainer_version") != "step08.1":
        raise ValueError("unversioned or unsupported neural model")
    for relative, metadata in manifest["artifacts"].items():
        path = model_root / relative
        if not path.is_file() or file_sha256(path) != metadata["sha256"] or path.stat().st_size != metadata["bytes"]:
            raise ValueError(f"model artifact hash/size mismatch: {relative}")
    metrics = json.loads((model_root / "metrics.json").read_text(encoding="utf-8"))
    matching_selection_rules(manifest, metrics)
    model = model_root / "accepted-model.onnx"
    fixture = json.loads((model_root / "onnx-parity-fixture.json").read_text(encoding="utf-8"))
    if fixture["schema_version"] != "1.0.0" or fixture["model_sha256"] != file_sha256(model):
        raise ValueError("ONNX fixture interface or model hash mismatch")
    if tuple(fixture["step_feature_names"]) != STEP_FEATURES or tuple(fixture["context_feature_names"]) != CONTEXT_FEATURES:
        raise ValueError("ONNX feature contract mismatch")
    return model, manifest, file_sha256(manifest_path)


def load_context_candidates(root: Path, manifest: dict, index: int) -> tuple[dict, list[dict]]:
    entry = next((item for item in manifest["entries"] if item["context_index"] == index), None)
    if entry is None:
        raise ValueError(f"context index {index} is absent from candidate manifest")
    context_path, candidate_path = root / entry["context_path"], root / entry["candidate_path"]
    if file_sha256(context_path) != entry["context_sha256"] or file_sha256(candidate_path) != entry["candidate_sha256"]:
        raise ValueError("candidate shard hash mismatch")
    context = json.loads(context_path.read_text(encoding="utf-8"))
    candidates = [json.loads(line) for line in candidate_path.read_text(encoding="utf-8").splitlines() if line]
    return context, candidates


def hard_validate(context_document: dict, candidate: dict, allowed_r: tuple[int, ...]) -> None:
    context = CurveContext.from_document(context_document)
    if candidate.get("schema_version") != "1.0.0" or candidate.get("validation_status") != "valid":
        raise ValueError("candidate is unversioned or was not validated")
    for key in ("context_id", "curve_id", "subgroup_id"):
        if candidate[key] != context_document[key]:
            raise ValueError(f"candidate {key} mismatch")
    r = candidate["r"]
    if r not in allowed_r or len(candidate["steps"]) != r:
        raise ValueError("candidate r is not allowed or step count differs")
    generator = context.generator
    target_raw = context_document["target"]
    target = (int(target_raw["x"]), int(target_raw["y"]))
    seen: set[tuple[int, int]] = set()
    for item in candidate["steps"]:
        alpha, beta = int(item["alpha"]), int(item["beta"])
        point = (int(item["x"]), int(item["y"]))
        if not 0 <= alpha < context.q or not 0 <= beta < context.q or (alpha == 0 and beta == 0):
            raise ValueError("invalid coefficient pair")
        x, y = point
        if (y * y - (x * x * x + context.a * x + context.b)) % context.p:
            raise ValueError("increment is off curve")
        reconstructed = add(multiply(generator, alpha, context.p, context.a),
                            multiply(target, beta, context.p, context.a), context.p, context.a)
        if reconstructed != point or multiply(point, context.q, context.p, context.a) is not None:
            raise ValueError("increment reconstruction/subgroup validation failed")
        if point in seen or ((point[0], (-point[1]) % context.p) in seen):
            raise ValueError("duplicate or inverse increment pair")
        seen.add(point)


def tensors(context: dict, candidates: list[dict]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    count = len(candidates)
    steps = np.zeros((count, 64, 4), dtype=np.float32)
    mask = np.zeros((count, 64), dtype=np.float32)
    global_features = np.zeros((count, 8), dtype=np.float32)
    p, q = int(context["modulus"]), int(context["subgroup_order"])
    for row, candidate in enumerate(candidates):
        r = candidate["r"]
        for column, item in enumerate(candidate["steps"]):
            steps[row, column] = (int(item["alpha"]) / q, int(item["beta"]) / q,
                                  int(item["x"]) / p, int(item["y"]) / p)
            mask[row, column] = 1
        global_features[row] = (context["field_bits"] / 20, math.ceil(math.log2(q)) / 20,
                                *(float(r == value) for value in (8, 16, 32, 64)),
                                float(candidate["family"] == "random"),
                                float(context["model_mode"] == "edwards_convertible"))
    return steps, mask, global_features


def preserve_ties(rows: list[dict], key: str, count: int, tolerance: float) -> list[dict]:
    finite_number(tolerance, "tie tolerance")
    if type(count) is not int or count < 1 or tolerance < 0:
        raise ValueError("invalid shortlist size or tolerance")
    for row in rows:
        finite_number(row[key], "candidate score")
    ordered = sorted(rows, key=lambda row: (-row[key], row["candidate_id"]))
    if len(ordered) <= count:
        return ordered
    boundary = ordered[count - 1][key]
    return [row for row in ordered if row[key] >= boundary - tolerance]


def probe(context: CurveContext, candidate: dict, settings: SelectorSettings) -> dict | None:
    if not settings.probe_steps:
        return None
    increments = candidate_increments(candidate)
    results = []
    for repeat in range(settings.probe_repeats):
        seed = derive_seed(settings.root_seed, context.context_id, candidate["candidate_id"], "probe", repeat)
        point = multiply(context.generator, seed % context.q, context.p, context.a)
        visited: dict[tuple[int, int] | None, int] = {}
        collision_step = None
        for step in range(settings.probe_steps):
            if point in visited:
                collision_step = step
                break
            visited[point] = step
            point = add(point, increments[tag(point, candidate["r"])], context.p, context.a)
        results.append({"repeat": repeat, "seed": str(seed), "unique_states": len(visited),
                        "collision_step": collision_step,
                        "unique_ratio": len(visited) / settings.probe_steps})
    return {"steps": settings.probe_steps, "repeats": settings.probe_repeats,
            "mean_unique_ratio": float(np.mean([item["unique_ratio"] for item in results])), "runs": results}


def normalize(rows: list[dict], key: str) -> dict[str, float]:
    values = [row[key] for row in rows]
    finite_array(values, f"candidate {key}")
    low, high = min(values), max(values)
    span = finite_number(high - low, f"candidate {key} range")
    return {row["candidate_id"]: (row[key] - low) / span if span > 0 else 0.5 for row in rows}


def choose_policies(rows: list[dict], settings: SelectorSettings) -> tuple[dict[str, dict], dict]:
    for row in rows:
        finite_number(row["neural_score"], "neural score")
    valid = sorted(rows, key=lambda row: row["candidate_id"])
    by_id = {row["candidate_id"]: row for row in valid}
    rng = np.random.Generator(np.random.PCG64(derive_seed(settings.root_seed, valid[0]["context_id"], "random-policy")))
    choices: dict[str, dict] = {"random": valid[int(rng.integers(0, len(valid)))]}
    authored = next((by_id[value] for value in settings.hand_authored_candidate_ids if value in by_id), None)
    if authored is None:
        raise ValueError("no configured hand-authored baseline belongs to this context")
    choices["hand_authored"] = authored
    choices["neural_only"] = max(valid, key=lambda row: (row["neural_score"], -len(row["candidate_id"]), row["candidate_id"]))
    sampled = [row for row in valid if row.get("sampled", {}).get("status") in ("ok", "partial_failure")]
    if not sampled:
        raise ValueError("sampled-oracle policy has no successful estimate")
    for row in sampled:
        finite_number(row["sampled"]["sampled_spectral_gap_mean"], "sampled spectral gap")
    choices["sampled_oracle"] = max(sampled, key=lambda row: (row["sampled"]["sampled_spectral_gap_mean"], row["candidate_id"]))
    exact = [row for row in valid if row.get("exact", {}).get("status") == "ok"]
    for row in exact:
        finite_number(row["exact"]["exact_spectral_gap"], "exact spectral gap")
    if settings.enable_exact_oracle and exact:
        choices["exact_oracle"] = max(exact, key=lambda row: (row["exact"]["exact_spectral_gap"], row["candidate_id"]))

    finalists = [row for row in valid if row.get("refined")]
    spectral = normalize(finalists, "spectral_signal")
    entropy = normalize(finalists, "entropy_signal")
    short_cycle = normalize(finalists, "short_cycle_penalty")
    arithmetic = normalize(finalists, "arithmetic_cost")
    uncertainty = normalize(finalists, "spectral_uncertainty")
    probe_score = normalize(finalists, "probe_signal")
    components = {}
    for row in finalists:
        cid = row["candidate_id"]
        score = (settings.weights["spectral"] * spectral[cid] + settings.weights["entropy"] * entropy[cid]
                 - settings.weights["short_cycle"] * short_cycle[cid]
                 - settings.weights["arithmetic"] * arithmetic[cid]
                 - settings.weights["uncertainty"] * uncertainty[cid]
                 + settings.weights["probe"] * probe_score[cid])
        finite_number(score, "multi-criteria score")
        components[cid] = {"normalized_spectral": spectral[cid], "normalized_entropy": entropy[cid],
                           "normalized_short_cycle_penalty": short_cycle[cid],
                           "normalized_arithmetic_cost": arithmetic[cid],
                           "normalized_uncertainty": uncertainty[cid], "normalized_probe": probe_score[cid],
                           "multi_criteria_score": score}
    choices["multi_criteria"] = max(finalists, key=lambda row: (components[row["candidate_id"]]["multi_criteria_score"], row["candidate_id"]))
    return choices, components


def executable_walk(candidate: dict) -> dict:
    """Materialize the complete Step 05 contract; never infer it in a worker."""
    return {"schema_version": "1.0.0", "candidate_id": candidate["candidate_id"],
            "context_id": candidate["context_id"], "curve_id": candidate["curve_id"],
            "subgroup_id": candidate["subgroup_id"], "configuration_hash": candidate["configuration_hash"],
            "partition": "tag_mod_r", "arithmetic_mode": "affine_weierstrass",
            "root_seed": candidate["candidate_seed"], "r": candidate["r"],
            "tag_mapping": list(range(candidate["r"])),
            "feature_flags": {"assert_invariant": False, "negation_canonicalization": False,
                              "non_backtracking": False, "reject_inverse_pairs": True,
                              "short_cycle_bound": 0},
            "restart_policy": {"max_steps_per_restart": 1_000_000, "max_restarts": 4},
            "steps": [{"alpha": step["alpha"], "beta": step["beta"],
                       "point": {"x": step["x"], "y": step["y"]}} for step in candidate["steps"]]}


def select_context(context_document: dict, candidates: list[dict], session: ort.InferenceSession,
                   settings: SelectorSettings) -> tuple[dict, dict[str, dict]]:
    started = time.perf_counter()
    timings: dict[str, float] = {}
    stage = time.perf_counter()
    invalid = []
    valid = []
    for candidate in candidates:
        try:
            hard_validate(context_document, candidate, settings.allowed_r)
            valid.append(candidate)
        except Exception as error:
            invalid.append({"candidate_id": candidate.get("candidate_id"), "reason": type(error).__name__, "detail": str(error)})
    if not valid or set(candidate["r"] for candidate in valid) != set(settings.allowed_r):
        raise ValueError("hard-valid pool does not cover every allowed r")
    timings["hard_validation_seconds"] = time.perf_counter() - stage

    stage = time.perf_counter()
    step_values, masks, contexts = tensors(context_document, valid)
    predictions = session.run(["score"], {"steps": step_values, "mask": masks, "context": contexts})[0]
    finite_array(predictions, "neural predictions")
    if predictions.shape != (len(valid),):
        raise ValueError("neural prediction shape mismatch")
    rows = [{"candidate_id": candidate["candidate_id"], "context_id": candidate["context_id"],
             "configuration_hash": candidate["configuration_hash"], "family": candidate["family"], "r": candidate["r"],
             "neural_score": float(score), "neural_uncertainty": 0.0, "candidate": candidate}
            for candidate, score in zip(valid, predictions, strict=True)]
    shortlist = preserve_ties(rows, "neural_score", settings.neural_top_k, settings.tie_tolerance)
    shortlist_ids = {row["candidate_id"] for row in shortlist}
    for row in rows:
        if row["candidate_id"] not in shortlist_ids:
            row["refinement_outcome"] = {"level": 0, "reason": "not_neural_shortlisted"}
    timings["neural_seconds"] = time.perf_counter() - stage

    context = CurveContext.from_document(context_document)
    stage = time.perf_counter()
    # Low-fidelity sampled evaluation covers all candidates and defines the sampled-oracle baseline.
    for r in settings.allowed_r:
        plans = [shared_sample(context, r, settings.sample_counts[0],
                               derive_seed(settings.root_seed, context.context_id, r, 0, repeat))
                 for repeat in range(settings.sample_repeats)]
        for row in (item for item in rows if item["r"] == r):
            evaluation = sampled_evaluate(context, candidate_increments(row["candidate"]), r, plans, 1e-10)
            record_evaluation(row, evaluation, 0, settings.sample_counts[0])
    active = [row for row in shortlist if row["sampled"]["status"] in ("ok", "partial_failure")]
    if not active:
        raise SelectionEvaluationError(0, shortlist)
    for level, sample_count in enumerate(settings.sample_counts[1:], start=1):
        for r in settings.allowed_r:
            group = [row for row in active if row["r"] == r]
            if not group:
                continue
            plans = [shared_sample(context, r, sample_count,
                                   derive_seed(settings.root_seed, context.context_id, r, level, repeat))
                     for repeat in range(settings.sample_repeats)]
            for row in group:
                evaluation = sampled_evaluate(context, candidate_increments(row["candidate"]), r, plans, 1e-10)
                record_evaluation(row, evaluation, level, sample_count)
        active = [row for row in active if row["sampled"]["status"] in ("ok", "partial_failure")]
        if not active:
            raise SelectionEvaluationError(level, shortlist)
        if level < len(settings.sample_counts) - 1 and len(active) > 1:
            ordered = sorted(active, key=lambda row: (-row["sampled"]["sampled_spectral_gap_mean"], row["candidate_id"]))
            best_lower = ordered[0]["sampled"]["sampled_spectral_gap_mean"] - ordered[0]["sampled"]["sampled_spectral_gap_ci95_half_width"]
            active = []
            for row in ordered:
                upper = row["sampled"]["sampled_spectral_gap_mean"] + row["sampled"]["sampled_spectral_gap_ci95_half_width"]
                if upper >= best_lower:
                    active.append(row)
                else:
                    row["refinement_outcome"] = {"level": level, "reason": "interval_pruned",
                        "candidate_upper": upper, "leader_lower": best_lower,
                        "leader_candidate_id": ordered[0]["candidate_id"]}
    for row in active:
        row["refined"] = True
        row["refinement_outcome"] = {"level": len(settings.sample_counts) - 1,
                                     "reason": "completed_refinement"}
    if not active:
        raise ValueError("sampled refinement produced no finalist")
    timings["sampled_seconds"] = time.perf_counter() - stage

    stage = time.perf_counter()
    if settings.enable_exact_oracle:
        for row in rows:
            row["exact"] = exact_evaluate(context, candidate_increments(row["candidate"]), row["r"],
                                           settings.exact_max_subgroup_order, 1e-10)
    timings["exact_seconds"] = time.perf_counter() - stage

    stage = time.perf_counter()
    for row in active:
        row["probe"] = probe(context, row["candidate"], settings)
        sampled = row["sampled"]
        final_repeat = sampled["repeat_estimates"]
        row["spectral_signal"] = sampled["sampled_spectral_gap_mean"]
        row["spectral_uncertainty"] = sampled["sampled_spectral_gap_ci95_half_width"]
        row["entropy_signal"] = float(np.mean([item["normalized_row_entropy"] for item in final_repeat]))
        row["short_cycle_penalty"] = float(np.mean([item["short_return_probability_1"] +
                                                      item["short_return_probability_2"] +
                                                      item["short_return_probability_3"] for item in final_repeat]))
        row["arithmetic_cost"] = row["r"] / 64.0
        row["probe_signal"] = row["probe"]["mean_unique_ratio"] if row["probe"] else 0.0
    choices, components = choose_policies(rows, settings)
    timings["probe_and_decision_seconds"] = time.perf_counter() - stage
    timings["total_seconds"] = time.perf_counter() - started

    trace_rows = []
    for row in rows:
        cid = row["candidate_id"]
        trace_rows.append({key: value for key, value in row.items() if key != "candidate"} | {
            "hard_validation": "accepted", "neural_shortlisted": cid in shortlist_ids,
            "promotion_reason": "neural_top_k_or_tie" if cid in shortlist_ids else "not_promoted_by_experimental_neural_stage",
            "finalist": bool(row.get("refined")), "multi_criteria": components.get(cid),
            "selected_by": [policy for policy, choice in choices.items() if choice["candidate_id"] == cid]})
    policy_documents = {}
    for policy, choice in choices.items():
        policy_documents[policy] = {"schema_version": "1.0.0", "selector_version": settings.selector_version,
                                    "policy": policy, "policy_hash": sha256(canonical_bytes({"policy": policy, "settings": asdict(settings)})),
                                    "candidate": choice["candidate"],
                                    "walk_configuration": executable_walk(choice["candidate"]),
                                    "configuration_hash": choice["configuration_hash"]}
    trace = {"schema_version": "1.0.0", "selector_version": settings.selector_version,
             "experiment_id": settings.experiment_id, "context_id": context.context_id,
             "authority_note": "neural scoring is experimental; sampled spectral refinement is authoritative",
             "invalid_candidates": invalid, "candidates": trace_rows,
             "policy_selections": {policy: value["candidate"]["candidate_id"] for policy, value in policy_documents.items()},
             "unavailable_policies": [policy for policy in POLICIES if policy not in policy_documents],
             "timing": timings}
    return trace, policy_documents


def run(settings: SelectorSettings, project_root: Path) -> dict:
    project_root = project_root.resolve()
    artifacts = (project_root / "artifacts").resolve()
    candidate_root, model_root, output = [(project_root / item).resolve() for item in
                                          (settings.candidate_root, settings.model_root, settings.output_root)]
    if any(artifacts not in item.parents for item in (candidate_root, model_root, output)):
        raise ValueError("selector path escaped artifacts root")
    candidate_manifest, candidate_hash = checked_manifest(candidate_root)
    model_path, model_manifest, model_manifest_hash = checked_model(model_root)
    config_hash = sha256(canonical_bytes(asdict(settings)))
    output.mkdir(parents=True, exist_ok=True)
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    if tuple(item.name for item in session.get_inputs()) != ("steps", "mask", "context") or tuple(item.name for item in session.get_outputs()) != ("score",):
        raise ValueError("ONNX runtime interface mismatch")
    entries = []
    observation = []
    for index in settings.context_indices:
        context, candidates = load_context_candidates(candidate_root, candidate_manifest, index)
        trace, selections = select_context(context, candidates, session, settings)
        context_root = output / f"context-{index:06d}"
        config_root = context_root / "selected-configurations"
        config_root.mkdir(parents=True, exist_ok=True)
        trace_bytes = canonical_bytes({key: value for key, value in trace.items() if key != "timing"}, indent=2)
        atomic_write(context_root / "decision-trace.json", trace_bytes)
        for policy, document in selections.items():
            atomic_write(config_root / f"{policy}.json", canonical_bytes(document, indent=2))
        entries.append({"context_index": index, "context_id": context["context_id"],
                        "trace_path": f"context-{index:06d}/decision-trace.json", "trace_sha256": sha256(trace_bytes),
                        "selections": {policy: {"path": f"context-{index:06d}/selected-configurations/{policy}.json",
                                                "sha256": file_sha256(config_root / f"{policy}.json"),
                                                "candidate_id": document["candidate"]["candidate_id"],
                                                "configuration_hash": document["configuration_hash"]}
                                       for policy, document in selections.items()}})
        observation.append({"context_index": index, **trace["timing"]})
    manifest = {"schema_version": "1.0.0", "selector_version": settings.selector_version,
                "experiment_id": settings.experiment_id, "complete": True, "configuration_hash": config_hash,
                "candidate_manifest_hash": candidate_hash, "model_manifest_hash": model_manifest_hash,
                "model_sha256": model_manifest["artifacts"]["accepted-model.onnx"]["sha256"],
                "policies": list(POLICIES), "entries": entries}
    manifest_bytes = canonical_bytes(manifest, indent=2)
    atomic_write(output / "manifest.json", manifest_bytes)
    atomic_write(output / "manifest.sha256", (sha256(manifest_bytes) + "  manifest.json\n").encode())
    atomic_write(output / "runtime.json", canonical_bytes({"schema_version": "1.0.0",
                 "note": "observational timings are excluded from deterministic hashes", "contexts": observation}, indent=2))
    return {"manifest_hash": sha256(manifest_bytes), "contexts": len(entries),
            "policy_outputs": sum(len(entry["selections"]) for entry in entries), "complete": True}


def project_root(start: Path) -> Path:
    for candidate in (start, *start.parents):
        if (candidate / "AdaptiveRhoPlatform.sln").is_file():
            return candidate
    raise FileNotFoundError("AdaptiveRhoPlatform.sln not found")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    args = parser.parse_args()
    settings = SelectorSettings.load(args.config.resolve())
    print(json.dumps(run(settings, project_root(args.config.resolve().parent)), sort_keys=True))


if __name__ == "__main__":
    main()
