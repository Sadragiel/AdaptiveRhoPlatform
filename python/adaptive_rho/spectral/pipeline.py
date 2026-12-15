"""Atomic, resumable multi-fidelity labeling pipeline for Step 07."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import hashlib
import json
import math
from pathlib import Path
import os
import tempfile
import time

import numpy as np
from scipy.stats import spearmanr

from .evaluator import (CurveContext, candidate_increments, exact_evaluate,
                        sampled_evaluate, shared_sample, subgroup_states, tag)


def canonical_bytes(value: object, *, indent: int | None = None) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":") if indent is None else None,
                       indent=indent, ensure_ascii=False) + "\n").encode()


def sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    return sha256(path.read_bytes())


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=path.name + ".tmp-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


@dataclass(frozen=True)
class SpectralSettings:
    schema_version: str
    evaluator_version: str
    experiment_id: str
    root_seed: int
    input_root: str
    output_root: str
    exact_max_subgroup_order: int
    sample_counts: tuple[int, ...]
    repeats: int
    confidence_half_width: float
    top_k: int
    numerical_tolerance: float
    tag_function: str
    tag_mapping: str

    @classmethod
    def load(cls, path: Path) -> "SpectralSettings":
        raw = json.loads(path.read_text(encoding="utf-8"))
        expected = {field.name for field in cls.__dataclass_fields__.values()}
        unknown = set(raw) - expected
        missing = expected - set(raw)
        if unknown or missing:
            raise ValueError(f"spectral config mismatch; unknown={sorted(unknown)}, missing={sorted(missing)}")
        raw["sample_counts"] = tuple(raw["sample_counts"])
        return cls(**raw).validate()

    def validate(self) -> "SpectralSettings":
        if self.schema_version != "1.0.0" or self.evaluator_version != "step07.1":
            raise ValueError("unsupported spectral schema/evaluator version")
        if self.root_seed < 0 or self.exact_max_subgroup_order < 2:
            raise ValueError("seeds and feasibility limits are invalid")
        if not self.sample_counts or tuple(sorted(set(self.sample_counts))) != self.sample_counts:
            raise ValueError("sample_counts must be unique and strictly increasing")
        if min(self.sample_counts) < 32 or self.repeats < 2 or self.top_k < 1:
            raise ValueError("sampling configuration is below the accepted minimum")
        if not 0 < self.confidence_half_width < 1 or not 0 < self.numerical_tolerance < 1e-3:
            raise ValueError("numerical tolerances are invalid")
        if self.tag_function != "sha256_point_mod_r" or self.tag_mapping != "identity":
            raise ValueError("step07.1 accepts only the explicit Step 06 SHA-256 tag and identity mapping")
        for value in (self.input_root, self.output_root):
            path = Path(value)
            if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "artifacts":
                raise ValueError("input_root and output_root must remain below project artifacts/")
        return self


def derive_seed(root: int, *parts: object) -> int:
    digest = hashlib.sha256((str(root) + ":" + ":".join(map(str, parts))).encode()).digest()
    return int.from_bytes(digest[:8], "little") & ((1 << 63) - 1)


def load_input_manifest(input_root: Path) -> tuple[dict, str]:
    manifest_path = input_root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not manifest.get("complete"):
        raise ValueError("candidate input manifest is incomplete")
    expected = (input_root / "manifest.sha256").read_text(encoding="ascii").split()[0]
    actual = file_sha256(manifest_path)
    if expected != actual:
        raise ValueError(f"candidate manifest hash mismatch: expected {expected}, actual {actual}")
    return manifest, actual


def estimate(settings: SpectralSettings, input_root: Path) -> dict:
    manifest, input_hash = load_input_manifest(input_root)
    contexts = manifest["completed_contexts"]
    rows = manifest["candidate_rows"]
    max_matrix_bytes = 64 * 64 * 8
    sampled_transitions = rows * settings.repeats * sum(settings.sample_counts)
    exact_upper_bound = rows * settings.exact_max_subgroup_order
    output_upper_bound = rows * (18_000 + settings.repeats * len(settings.sample_counts) * 8_000) + 1_000_000
    return {"input_manifest_hash": input_hash, "contexts": contexts, "candidate_rows": rows,
            "max_matrix_bytes": max_matrix_bytes, "sampled_transition_upper_bound": sampled_transitions,
            "exact_transition_upper_bound": exact_upper_bound, "output_upper_bound_bytes": output_upper_bound,
            "estimated_runtime_seconds": round((sampled_transitions + exact_upper_bound) / 75_000, 3)}


def cheap_features(candidate: dict, context: dict) -> dict:
    q = int(context["subgroup_order"])
    alpha = np.array([int(step["alpha"]) / q for step in candidate["steps"]], dtype=float)
    beta = np.array([int(step["beta"]) / q for step in candidate["steps"]], dtype=float)
    return {"requires_transition_matrix": False, "r": candidate["r"], "family": candidate["family"],
            "field_bits": context["field_bits"], "subgroup_bits": int(math.ceil(math.log2(q))),
            "model_mode": context["model_mode"], "alpha_mean_normalized": float(alpha.mean()),
            "alpha_std_normalized": float(alpha.std()), "beta_mean_normalized": float(beta.mean()),
            "beta_std_normalized": float(beta.std())}


def evaluate_group(settings: SpectralSettings, context_document: dict, candidates: list[dict], timings: dict) -> list[dict]:
    context = CurveContext.from_document(context_document)
    rows: list[dict] = []
    cached_points = subgroup_states(context) if context.q <= settings.exact_max_subgroup_order else None
    cached_tags = {r: np.fromiter((tag(point, r) for point in cached_points), dtype=np.int64, count=context.q)
                   for r in sorted(set(candidate["r"] for candidate in candidates))} if cached_points is not None else {}
    for candidate in candidates:
        started = time.perf_counter()
        exact = exact_evaluate(context, candidate_increments(candidate), candidate["r"],
                               settings.exact_max_subgroup_order, settings.numerical_tolerance,
                               cached_points, cached_tags.get(candidate["r"]))
        timings["exact_seconds"] += time.perf_counter() - started
        rows.append({"schema_version": "1.0.0", "evaluator_version": settings.evaluator_version,
                     "candidate_id": candidate["candidate_id"], "context_id": candidate["context_id"],
                     "curve_id": candidate["curve_id"], "subgroup_id": candidate["subgroup_id"],
                     "configuration_hash": candidate["configuration_hash"], "split": candidate["split"],
                     "family": candidate["family"], "r": candidate["r"],
                     "cheap_features": cheap_features(candidate, context_document),
                     "exact_result": exact, "sampled_estimates": [], "adaptive_stop_reason": None})

    for r in sorted(set(candidate["r"] for candidate in candidates)):
        indices = [i for i, candidate in enumerate(candidates) if candidate["r"] == r]
        active = set(indices)
        for level, sample_count in enumerate(settings.sample_counts):
            plan_started = time.perf_counter()
            plans = [shared_sample(context, r, sample_count,
                                   derive_seed(settings.root_seed, context.context_id, r, level, repeat))
                     for repeat in range(settings.repeats)]
            timings["sampling_plan_seconds_by_level"][str(level)] += time.perf_counter() - plan_started
            for index in sorted(active):
                started = time.perf_counter()
                result = sampled_evaluate(context, candidate_increments(candidates[index]), r,
                                          plans, settings.numerical_tolerance)
                duration = time.perf_counter() - started
                timings["sampled_seconds"] += duration
                timings["sampled_seconds_by_level"][str(level)] += duration
                result["fidelity_level"] = level
                rows[index]["sampled_estimates"].append(result)
            successful = [(i, rows[i]["sampled_estimates"][-1]) for i in active
                          if rows[i]["sampled_estimates"][-1]["status"] == "ok"]
            if level == len(settings.sample_counts) - 1:
                for index in active:
                    rows[index]["adaptive_stop_reason"] = "maximum_fidelity"
                break
            if len(successful) <= settings.top_k:
                continue
            ordered = sorted(successful, key=lambda item: item[1]["sampled_spectral_gap_mean"], reverse=True)
            selected = ordered[:settings.top_k]
            boundary_lower = min(value["sampled_spectral_gap_mean"] - value["sampled_spectral_gap_ci95_half_width"]
                                 for _, value in selected)
            contenders = {index for index, value in ordered
                          if value["sampled_spectral_gap_mean"] + value["sampled_spectral_gap_ci95_half_width"] >= boundary_lower}
            selected_confident = all(value["sampled_spectral_gap_ci95_half_width"] <= settings.confidence_half_width
                                     for _, value in selected)
            if selected_confident and len(contenders) == settings.top_k:
                for index in active:
                    rows[index]["adaptive_stop_reason"] = "top_k_resolved"
                break
            dropped = active - contenders
            for index in dropped:
                rows[index]["adaptive_stop_reason"] = "confidence_dominated"
            active = contenders
    return rows


def accuracy_and_stability(rows: list[dict], settings: SpectralSettings) -> dict:
    curves = []
    stability = []
    for level, sample_count in enumerate(settings.sample_counts):
        pairs = []
        for row in rows:
            exact = row["exact_result"]
            sampled = next((item for item in row["sampled_estimates"] if item["fidelity_level"] == level), None)
            if exact.get("status") == "ok" and sampled and sampled.get("status") == "ok":
                pairs.append((row, exact["exact_spectral_gap"], sampled["sampled_spectral_gap_mean"]))
        errors = np.array([sampled - exact for _, exact, sampled in pairs])
        curves.append({"fidelity_level": level, "sample_count": sample_count, "comparable_rows": len(pairs),
                       "mae": float(np.mean(np.abs(errors))) if len(errors) else None,
                       "rmse": float(np.sqrt(np.mean(errors ** 2))) if len(errors) else None,
                       "bias": float(np.mean(errors)) if len(errors) else None})
        group_values = []
        keys = sorted(set((row["context_id"], row["r"]) for row, _, _ in pairs))
        for key in keys:
            group = [(row, exact, sampled) for row, exact, sampled in pairs if (row["context_id"], row["r"]) == key]
            if len(group) < 2:
                continue
            exact_values = [item[1] for item in group]
            sampled_values = [item[2] for item in group]
            correlation = spearmanr(exact_values, sampled_values).statistic
            exact_top = {item[0]["candidate_id"] for item in sorted(group, key=lambda item: item[1], reverse=True)[:settings.top_k]}
            sampled_top = {item[0]["candidate_id"] for item in sorted(group, key=lambda item: item[2], reverse=True)[:settings.top_k]}
            group_values.append({"context_id": key[0], "r": key[1],
                                 "spearman": None if np.isnan(correlation) else float(correlation),
                                 "top_k_overlap": len(exact_top & sampled_top) / settings.top_k})
        valid_correlations = [item["spearman"] for item in group_values if item["spearman"] is not None]
        stability.append({"fidelity_level": level, "sample_count": sample_count, "groups": len(group_values),
                          "mean_spearman": float(np.mean(valid_correlations)) if valid_correlations else None,
                          "mean_top_k_overlap": float(np.mean([item["top_k_overlap"] for item in group_values])) if group_values else None,
                          "group_results": group_values})
    return {"accuracy_cost_curve": curves, "candidate_order_stability": stability}


def validate_resume_marker(output: Path, marker_path: Path, config_hash: str, input_hash: str) -> None:
    marker = json.loads(marker_path.read_text(encoding="utf-8"))
    if marker["configuration_hash"] != config_hash or marker["input_candidate_sha256"] != input_hash:
        raise ValueError("resume marker belongs to different spectral inputs")
    label = output / marker["label_path"]
    if not label.is_file() or file_sha256(label) != marker["label_sha256"]:
        raise ValueError("label resume shard is missing or corrupt")


def run(settings: SpectralSettings, project_root: Path, maximum_contexts: int | None = None) -> dict:
    project_root = project_root.resolve()
    artifacts = (project_root / "artifacts").resolve()
    input_root = (project_root / settings.input_root).resolve()
    output = (project_root / settings.output_root).resolve()
    if artifacts not in input_root.parents or artifacts not in output.parents:
        raise ValueError("artifact path escaped project artifacts root")
    source_manifest, source_manifest_hash = load_input_manifest(input_root)
    config_hash = sha256(canonical_bytes(asdict(settings)))
    (output / "labels").mkdir(parents=True, exist_ok=True)
    (output / "resume").mkdir(parents=True, exist_ok=True)
    remaining = maximum_contexts if maximum_contexts is not None else 2**31
    timings = {"exact_seconds": 0.0, "sampled_seconds": 0.0,
               "sampled_seconds_by_level": {str(i): 0.0 for i in range(len(settings.sample_counts))},
               "sampling_plan_seconds_by_level": {str(i): 0.0 for i in range(len(settings.sample_counts))},
               "wall_seconds": 0.0}
    wall_start = time.perf_counter()
    for entry in source_manifest["entries"]:
        index = entry["context_index"]
        marker_path = output / "resume" / f"{index:06d}.complete.json"
        if marker_path.exists():
            validate_resume_marker(output, marker_path, config_hash, entry["candidate_sha256"])
            continue
        if remaining <= 0:
            break
        context_path = input_root / entry["context_path"]
        candidate_path = input_root / entry["candidate_path"]
        if file_sha256(context_path) != entry["context_sha256"] or file_sha256(candidate_path) != entry["candidate_sha256"]:
            raise ValueError("candidate input shard hash mismatch")
        context_document = json.loads(context_path.read_text(encoding="utf-8"))
        candidates = [json.loads(line) for line in candidate_path.read_text(encoding="utf-8").splitlines() if line]
        exact_before = timings["exact_seconds"]
        sampled_before = timings["sampled_seconds"]
        level_before = dict(timings["sampled_seconds_by_level"])
        plan_before = dict(timings["sampling_plan_seconds_by_level"])
        context_started = time.perf_counter()
        rows = evaluate_group(settings, context_document, candidates, timings)
        label_relative = f"labels/{index:06d}.jsonl"
        label_bytes = b"".join(canonical_bytes(row) for row in rows)
        atomic_write(output / label_relative, label_bytes)
        marker = {"schema_version": "1.0.0", "configuration_hash": config_hash,
                  "input_candidate_sha256": entry["candidate_sha256"], "context_index": index,
                  "label_path": label_relative, "label_sha256": sha256(label_bytes), "label_count": len(rows),
                  "timing": {"wall_seconds": time.perf_counter() - context_started,
                             "exact_seconds": timings["exact_seconds"] - exact_before,
                             "sampled_seconds": timings["sampled_seconds"] - sampled_before,
                             "sampled_seconds_by_level": {key: timings["sampled_seconds_by_level"][key] - level_before[key] for key in level_before},
                             "sampling_plan_seconds_by_level": {key: timings["sampling_plan_seconds_by_level"][key] - plan_before[key] for key in plan_before}}}
        atomic_write(marker_path, canonical_bytes(marker, indent=2))
        remaining -= 1
    timings["wall_seconds"] = time.perf_counter() - wall_start

    markers = sorted((output / "resume").glob("*.complete.json"))
    rows = []
    entries = []
    retained_timings = {"wall_seconds": 0.0, "exact_seconds": 0.0, "sampled_seconds": 0.0,
                        "sampled_seconds_by_level": {str(i): 0.0 for i in range(len(settings.sample_counts))},
                        "sampling_plan_seconds_by_level": {str(i): 0.0 for i in range(len(settings.sample_counts))}}
    for marker_path in markers:
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        source_entry = next(item for item in source_manifest["entries"] if item["context_index"] == marker["context_index"])
        validate_resume_marker(output, marker_path, config_hash, source_entry["candidate_sha256"])
        label_path = output / marker["label_path"]
        rows.extend(json.loads(line) for line in label_path.read_text(encoding="utf-8").splitlines() if line)
        entries.append({key: marker[key] for key in ("context_index", "label_path", "label_sha256", "label_count")})
        recorded = marker.get("timing", {})
        for key in ("wall_seconds", "exact_seconds", "sampled_seconds"):
            retained_timings[key] += recorded.get(key, 0.0)
        for key in retained_timings["sampled_seconds_by_level"]:
            retained_timings["sampled_seconds_by_level"][key] += recorded.get("sampled_seconds_by_level", {}).get(key, 0.0)
            retained_timings["sampling_plan_seconds_by_level"][key] += recorded.get("sampling_plan_seconds_by_level", {}).get(key, 0.0)
    reports = accuracy_and_stability(rows, settings)
    report_bytes = canonical_bytes(reports, indent=2)
    atomic_write(output / "accuracy-stability.json", report_bytes)
    complete = len(markers) == source_manifest["completed_contexts"]
    manifest = {"schema_version": "1.0.0", "evaluator_version": settings.evaluator_version,
                "experiment_id": settings.experiment_id, "configuration_hash": config_hash,
                "input_manifest_hash": source_manifest_hash, "complete": complete,
                "expected_contexts": source_manifest["completed_contexts"], "completed_contexts": len(markers),
                "label_rows": len(rows), "accuracy_stability_sha256": sha256(report_bytes), "entries": entries}
    manifest_bytes = canonical_bytes(manifest, indent=2)
    atomic_write(output / "manifest.json", manifest_bytes)
    atomic_write(output / "manifest.sha256", (sha256(manifest_bytes) + "  manifest.json\n").encode())
    benchmark = {"schema_version": "1.0.0", "note": "Runtime is observational and excluded from reproducibility hashes.",
                 **retained_timings, **estimate(settings, input_root)}
    atomic_write(output / "runtime-benchmark.json", canonical_bytes(benchmark, indent=2))
    return {"configuration_hash": config_hash, "manifest_hash": sha256(manifest_bytes),
            "completed_contexts": len(markers), "label_rows": len(rows), "complete": complete,
            "run_wall_seconds": timings["wall_seconds"], "retained_benchmark": retained_timings}


def project_root(start: Path) -> Path:
    for candidate in (start, *start.parents):
        if (candidate / "AdaptiveRhoPlatform.sln").is_file():
            return candidate
    raise FileNotFoundError("AdaptiveRhoPlatform.sln not found")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    parser.add_argument("--estimate-only", action="store_true")
    parser.add_argument("--max-contexts", type=int)
    args = parser.parse_args()
    settings = SpectralSettings.load(args.config.resolve())
    root = project_root(args.config.resolve().parent)
    if args.estimate_only:
        print(json.dumps(estimate(settings, root / settings.input_root), sort_keys=True))
        return
    if args.max_contexts is not None and args.max_contexts < 1:
        raise ValueError("--max-contexts must be positive")
    print(json.dumps(run(settings, root, args.max_contexts), sort_keys=True))


if __name__ == "__main__":
    main()
