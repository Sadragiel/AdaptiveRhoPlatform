"""Export pinned pilot artifacts to auditable Chapter 4 tables without running a worker."""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
import shutil
import tempfile
from pathlib import Path
from statistics import StatisticsError, correlation, fmean

from adaptive_rho.analysis.pilot import analyze
from adaptive_rho.pilot.materialize import POLICY
from adaptive_rho.pilot.validation import verify_outcomes
from adaptive_rho.spectral.pipeline import file_sha256

STAGES = ("generation", "evaluation", "training", "selection", "execution", "reduction")
HASH = re.compile(r"sha256:[0-9a-f]{64}")
SAFE_PATH = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.-]*)*")
TOTAL_BYTES = 1_000_000_000
KINDS = ("local_rehearsal", "aws_scientific_pilot")
SPECTRAL = "exact_spectral_gap"


def _load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _lines(path: Path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def _write_json(path: Path, data) -> None:
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")


def _csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        raise ValueError(f"empty table: {path.name}")
    with path.open("x", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def _safe(root: Path, relative: str, *, exists=True) -> Path:
    if not SAFE_PATH.fullmatch(relative) or any(p in (".", "..") for p in relative.split("/")):
        raise ValueError(f"invalid manifest path: {relative}")
    candidate = root.joinpath(*relative.split("/"))
    if root not in candidate.resolve(strict=exists).parents:
        raise ValueError(f"escaped manifest root: {relative}")
    return candidate


def _unique(rows, key, name: str) -> dict:
    result = {}
    for row in rows:
        value = key(row)
        if value in result:
            raise ValueError(f"duplicate {name}: {value}")
        result[value] = row
    return result


def _scalar_number(value, name: str, *, optional=False):
    if value is None and optional:
        return None
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError(f"invalid {name}")
    return value


class Sources:
    def __init__(self, root: Path, index: Path, expected_hash: str):
        self.root = root.resolve(strict=True)
        if not HASH.fullmatch(expected_hash) or file_sha256(index) != expected_hash:
            raise ValueError("source index hash mismatch")
        self.index_hash = expected_hash
        self.index = _load(index)
        if self.index["schema"] != "pilot-dissertation-sources.1" or self.index["kind"] not in KINDS:
            raise ValueError("unsupported source index")
        self.files = _unique(self.index["files"], lambda entry: entry["path"], "source file")
        if not 0 < len(self.files) <= 16384:
            raise ValueError("source inventory exceeds file limit")
        if {name.split("/")[0] for name in self.files} != set(STAGES):
            raise ValueError("exact stage inventory required")
        total = 0
        accepted_aws = self.index["kind"] == "aws_scientific_pilot"
        for name, item in self.files.items():
            if accepted_aws and (not item.get("key") or item.get("version_id") in (None, "", "null")):
                raise ValueError("cloud source inventory requires exact object versions")
            if type(item["bytes"]) is not int or item["bytes"] < 0:
                raise ValueError("invalid artifact size")
            total += item["bytes"]
            if total > TOTAL_BYTES:
                raise ValueError("artifact budget exceeded")
            self.get(name)

    def get(self, relative: str, declared_hash: str | None = None) -> Path:
        entry = self.files.get(relative)
        if not entry:
            raise ValueError(f"source file is not pinned: {relative}")
        path = _safe(self.root, relative)
        digest = entry["sha256"]
        if (not path.is_file() or path.stat().st_size != entry["bytes"]
                or (declared_hash is not None and digest != declared_hash) or file_sha256(path) != digest):
            raise ValueError(f"source file failed integrity validation: {relative}")
        return path

    def stage(self, name: str) -> tuple[dict, str]:
        filename = f"{name}/manifest.json"
        file = self.get(filename)
        digest = self.files[filename]["sha256"]
        if f"{name}/manifest.sha256" in self.files:
            marker = self.get(f"{name}/manifest.sha256").read_text(encoding="utf-8").split()[0]
            if marker.removeprefix("sha256:") != digest.removeprefix("sha256:"):
                raise ValueError(f"{name} inner manifest marker mismatch")
        doc = _load(file)
        if doc.get("complete") is False:
            raise ValueError(f"incomplete {name} stage")
        return doc, digest


def pin_rehearsal(root: Path, evidence: Path, output: Path) -> dict:
    root = root.resolve(strict=True)
    proof = _load(evidence)
    if proof.get("status") != "PASS" or proof.get("scienceLaunched") is not False or proof.get("fixture", {}).get("units") != 88:
        raise ValueError("independently checked 88-unit rehearsal receipt required")
    rows = []
    for stage in STAGES:
        for path in sorted((root / stage).rglob("*")):
            if path.is_symlink():
                raise ValueError("rehearsal source contains a symlink")
            if path.is_file():
                rows.append({"path": path.relative_to(root).as_posix(), "bytes": path.stat().st_size,
                             "sha256": file_sha256(path)})
    index = {"schema": "pilot-dissertation-sources.1", "kind": "local_rehearsal",
             "rehearsal_receipt_sha256": file_sha256(evidence), "files": rows}
    _write_json(output, index)
    return {"index_sha256": file_sha256(output), "files": len(rows)}


def _upstream(s: Sources) -> tuple[dict, dict, list, list, dict]:
    generation, generation_hash = s.stage("generation")
    labels, labels_hash = s.stage("evaluation")
    model, model_hash = s.stage("training")
    selection, selection_hash = s.stage("selection")
    training_meta = _load(s.get("training/dataset-metadata.json", model["artifacts"]["dataset-metadata.json"]["sha256"]))
    if (labels["input_manifest_hash"] != generation_hash or training_meta["candidate_manifest_hash"] != generation_hash
            or training_meta["label_manifest_hash"] != labels_hash or selection["candidate_manifest_hash"] != generation_hash
            or selection["model_manifest_hash"] != model_hash):
        raise ValueError("generation, labels, model or selection ancestry mismatch")

    contexts, candidates, label_rows = [], [], []
    for entry in generation["entries"]:
        context = _load(s.get("generation/" + entry["context_path"], entry["context_sha256"]))
        rows = _lines(s.get("generation/" + entry["candidate_path"], entry["candidate_sha256"]))
        if len(rows) != entry["candidate_count"] or any(row["context_id"] != context["context_id"] for row in rows):
            raise ValueError("candidate shard mismatch")
        contexts.append(context)
        candidates.extend(rows)
    for entry in labels["entries"]:
        rows = _lines(s.get("evaluation/" + entry["label_path"], entry["label_sha256"]))
        if len(rows) != entry["label_count"]:
            raise ValueError("label count mismatch")
        label_rows.extend(rows)
    contexts = _unique(contexts, lambda row: row["context_id"], "context")
    candidates = _unique(candidates, lambda row: row["candidate_id"], "candidate")
    label_rows = _unique(label_rows, lambda row: row["candidate_id"], "label")
    if set(candidates) != set(label_rows):
        raise ValueError("labels do not cover generated candidates")
    for cid, candidate in candidates.items():
        if any(candidate[name] != label_rows[cid][name] for name in ("context_id", "configuration_hash", "split", "r")):
            raise ValueError("candidate and label binding mismatch")

    trace_rows, sampled_rows, choices = [], [], {}
    runtime = _load(s.get("selection/runtime.json")) if "selection/runtime.json" in s.files else {"contexts": []}
    timings = _unique(runtime["contexts"], lambda row: row["context_index"], "selection runtime")
    for entry in selection["entries"]:
        context_id = entry["context_id"]
        if context_id in choices or contexts[context_id]["split"] != "test":
            raise ValueError("duplicate or non-TEST selection entry")
        trace = _load(s.get("selection/" + entry["trace_path"], entry["trace_sha256"]))
        if trace["context_id"] != context_id:
            raise ValueError("foreign selector trace")
        choices[context_id] = {}
        for policy, chosen in entry["selections"].items():
            s.get("selection/" + chosen["path"], chosen["sha256"])
            selected = candidates[chosen["candidate_id"]]
            if selected["context_id"] != context_id or trace["policy_selections"][policy] != chosen["candidate_id"]:
                raise ValueError("selector choice differs from trace")
            choices[context_id][policy] = chosen["candidate_id"]
        seen = set()
        for item in trace["candidates"]:
            candidate_id = item["candidate_id"]
            if (candidate_id in seen or candidates[candidate_id]["context_id"] != context_id
                    or candidates[candidate_id]["configuration_hash"] != item["configuration_hash"]):
                raise ValueError("duplicate or foreign candidate in selection trace")
            seen.add(candidate_id)
            label = label_rows[candidate_id]
            exact = label["exact_result"].get(SPECTRAL)
            prediction = item.get("neural_score")
            timing = timings.get(entry["context_index"], {})
            trace_rows.append({"context_id": context_id, "r": item["r"], "candidate_id": candidate_id,
                               "family": item["family"], "exact_label": exact, "prediction": prediction,
                               "in_shortlist": item["neural_shortlisted"],
                               "refinement_status": item["refinement_outcome"],
                               "selected_by": "|".join(item["selected_by"]),
                               "shared_selector_wall_seconds": timing.get("total_seconds"),
                               "trace_sha256": entry["trace_sha256"]})
        expected = {cid for cid, candidate in candidates.items() if candidate["context_id"] == context_id}
        if seen != expected:
            raise ValueError("selection trace does not cover the generated TEST pool")
    if set(choices) != {cid for cid, context in contexts.items() if context["split"] == "test"}:
        raise ValueError("incomplete TEST selection coverage")

    for cid, label in label_rows.items():
        for level in label["sampled_estimates"]:
            sampled_rows.append({"context_id": label["context_id"], "split": label["split"],
                                 "r": label["r"], "candidate_id": cid,
                                 "level": level["fidelity_level"], "sample_count": level["sample_count"],
                                 "repeats": level["repeat_count"], "successful_repeats": level["successful_repeats"],
                                 "status": level["status"], "exact_gap": label["exact_result"].get(SPECTRAL),
                                 "sampled_gap": level.get("sampled_spectral_gap_mean")})
    return contexts, label_rows, trace_rows, sampled_rows, {
        "choices": choices, "timings": list(timings.values()),
        "metrics": _load(s.get("training/metrics.json", model["artifacts"]["metrics.json"]["sha256"])),
        "hashes": {"generation_manifest": generation_hash, "label_manifest": labels_hash,
                   "model_manifest": model_hash, "selection_manifest": selection_hash},
    }


def _verified_execution(s: Sources, rows: list[dict], primary: list[dict], ablations: list[dict]) -> dict:
    # The plan's artifact-relative child paths match the original reduction worker's view.
    with tempfile.TemporaryDirectory(prefix="pilot-export-") as temporary:
        root = Path(temporary).resolve()
        for name in sorted(s.files):
            if name.startswith("generation/contexts/"):
                target = _safe(root, "artifacts/" + name, exists=False)
            elif name.startswith("execution/prepared/"):
                target = _safe(root, "artifacts/pilot-execution/" + name.removeprefix("execution/prepared/"), exists=False)
            else:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(s.get(name), target)
        by_id = _unique(rows, lambda row: row["unit_id"], "outcome")
        return {
            "primary": verify_outcomes(root, root/"artifacts/pilot-execution/primary", [by_id[u["unit_id"]] for u in primary]),
            "ablations": verify_outcomes(root, root/"artifacts/pilot-execution/ablations", [by_id[u["unit_id"]] for u in ablations]),
        }



def _spectral_table(samples: list[dict]) -> list[dict]:
    inventory = {row["candidate_id"] for row in samples}
    result = []
    for r, level, count in sorted({(row["r"], row["level"], row["sample_count"]) for row in samples}):
        rows = [row for row in samples if (row["r"], row["level"], row["sample_count"]) == (r, level, count)]
        candidates_r = {row["candidate_id"] for row in samples if row["r"] == r}
        valid = [row for row in rows if row["sampled_gap"] is not None and row["exact_gap"] is not None]
        if len({row["candidate_id"] for row in rows}) != len(rows):
            raise ValueError("duplicate observation at the same spectral level")
        result.append({"r": r, "fidelity_level": level, "sample_count": count,
                       "recorded_candidates": len(rows), "candidates_at_r": len(candidates_r),
                       "candidate_inventory_all_r": len(inventory), "exact_sampled_pairs": len(valid),
                       "usable_percent_of_recorded": 100 * len(valid) / len(rows),
                       "mae_on_available_pairs": fmean(abs(row["exact_gap"] - row["sampled_gap"]) for row in valid)
                       if valid else None})
    return result


def _scorer_table(traces: list[dict]) -> list[dict]:
    out = []
    for r in sorted({row["r"] for row in traces}):
        rows = [row for row in traces if row["r"] == r]
        if any(type(row["prediction"]) not in (int, float) or type(row["exact_label"]) not in (int, float)
               or not math.isfinite(row["prediction"]) or not math.isfinite(row["exact_label"]) for row in rows):
            raise ValueError("non-finite or missing TEST prediction")
        groups = {}
        for row in rows:
            groups.setdefault(row["context_id"], []).append(row)
        groups_with_four = top1 = top4 = 0
        regret = []
        for candidates in groups.values():
            best = max(candidates, key=lambda row: (row["exact_label"], row["candidate_id"]))
            ranked = sorted(candidates, key=lambda row: (row["prediction"], row["candidate_id"]), reverse=True)
            top1 += best["candidate_id"] == ranked[0]["candidate_id"]
            regret.append(best["exact_label"] - ranked[0]["exact_label"])
            if len(ranked) >= 4:
                groups_with_four += 1
                top4 += best["candidate_id"] in [row["candidate_id"] for row in ranked[:4]]
        deviations = [row["prediction"] - row["exact_label"] for row in rows]
        try:
            spearman = correlation([row["prediction"] for row in rows],
                                   [row["exact_label"] for row in rows], method="ranked")
        except StatisticsError:
            spearman = None
        out.append({"r": r, "test_contexts": len(groups), "candidate_pairs": len(rows),
                    "mae": fmean(map(abs, deviations)), "rmse": math.sqrt(fmean(x*x for x in deviations)),
                    "pooled_spearman": spearman, "oracle_top1_count": top1,
                    "oracle_top1_percent": 100 * top1 / len(groups),
                    "oracle_top4_evaluable_contexts": groups_with_four, "oracle_top4_count": top4,
                    "oracle_top4_percent": 100 * top4 / groups_with_four if groups_with_four else None,
                    "mean_context_regret": fmean(regret)})
    return out


def export(s: Sources, output: Path) -> dict:
    if output.exists():
        raise ValueError("export destination must be fresh")
    contexts, labels, traces, samples, upstream = _upstream(s)
    primary, ablations = [
        _load(s.get(f"execution/prepared/{role}/series-plan.json"))
        for role in ("primary", "ablations")
    ]
    shards = [_load(s.get(f"execution/results/pilot-shard-{i}-results.json")) for i in (0, 1)]
    if [len(rows) for rows in shards] != [44, 44] or (len(primary), len(ablations)) != (80, 8):
        raise ValueError("pilot requires two 44-unit shards, 80 primary and 8 ablations")
    units = _unique(primary + ablations, lambda unit: unit["unit_id"], "frozen unit")
    by_id = _unique(shards[0] + shards[1], lambda row: row["unit_id"], "outcome")
    if set(units) != set(by_id):
        raise ValueError("outputs differ from the frozen 88-unit inventory")
    science_role = "pilot_holdout"  # Internal runner role. Source receipt determines evidence class.
    primary_rows = [by_id[unit["unit_id"]] for unit in primary]
    comparison = analyze(primary_rows, baseline="random_static", expected_units=primary, data_role=science_role)
    equation = _verified_execution(s, shards[0] + shards[1], primary, ablations)
    if _load(s.get("reduction/report.json"))["equation_validation"] != equation:
        raise ValueError("independent result verification differs from reduction receipt")

    output_rows = []
    for role, plan in (("primary", primary), ("ablation", ablations)):
        for unit in plan:
            row = by_id[unit["unit_id"]]
            context = contexts[row["context_id"]]
            if context["split"] != "test" or (role == "primary" and any(
                    row["lineage"][name] != expected for name, expected in upstream["hashes"].items())):
                raise ValueError("foreign TEST unit lineage")
            order = int(context["subgroup_order"])
            work = _scalar_number(row.get("logical_steps"), "logical steps", optional=True)
            timing = {key: _scalar_number(row.get(key), key, optional=True) for key in (
                "first_verified_seconds", "wall_seconds", "setup_seconds", "unit_wall_seconds",
                "drain_after_verification_seconds")}
            # Worker aggregates can be partial after cancellation. Preserve recorded counts;
            # do not use them for normalized full-work comparisons for those outcomes.
            total_work_observed = work is not None and row["status"] == "success"
            selected = upstream["choices"][context["context_id"]].get(POLICY.get(row["method"]))
            gap = labels[selected]["exact_result"].get(SPECTRAL) if selected else None
            output_rows.append({"evidence_kind": s.index["kind"], "series": role, "unit_id": unit["unit_id"],
                                "context_id": row["context_id"], "r": row["r"], "paired_seed": row["paired_seed"],
                                "method": row["method"], "arithmetic_mode": unit["arithmetic_mode"],
                                "subgroup_order": order, "field_bits": int(context["modulus"]).bit_length(),
                                "candidate_id": selected, "candidate_exact_gap": gap, "status": row["status"],
                                "solution_verified": row["verified"], "deadline_seconds": row["deadline_seconds"],
                                **timing, "observed_logical_steps": work, "full_work_observed": total_work_observed,
                                "normalized_work": work / math.sqrt(order) if total_work_observed else None,
                                "configuration_hash": unit["lineage"]["configuration_hash"],
                                "context_sha256": unit["lineage"]["context_sha256"]})

    baseline = {(r["context_id"], r["r"], r["paired_seed"]): r for r in output_rows
                if r["series"] == "primary" and r["method"] == "random_static"}
    tables = []
    for method, counts in comparison["summaries"].items():
        rows = [r for r in output_rows if r["series"] == "primary" and r["method"] == method]
        paired = {}
        for row in rows:
            key = (row["context_id"], row["r"], row["paired_seed"])
            reference = baseline[key]
            if row["normalized_work"] is not None and reference["normalized_work"] is not None:
                paired.setdefault(row["context_id"], []).append((row["normalized_work"], reference["normalized_work"]))
        l_mean = fmean(fmean(x[0] for x in group) for group in paired.values()) if paired else None
        base_mean = fmean(fmean(x[1] for x in group) for group in paired.values()) if paired else None
        tables.append({"method": method, "contexts": counts["contexts"], "runs": counts["runs"],
                       "success": counts["success"], "timeout": counts["timeout"], "work_limit": counts["work_limit"],
                       "error": counts["error"], "capped_seconds": counts["context_weighted_capped_seconds"],
                       "complete_paired_work_contexts": len(paired), "complete_paired_work_repeats": sum(map(len, paired.values())),
                       "paired_normalized_work": l_mean, "paired_reference_normalized_work": base_mean,
                       "paired_work_reduction_pct": 100 * (base_mean - l_mean) / base_mean if base_mean else None,
                       "standalone_selection_ms": None})

    output.mkdir(parents=True)
    _csv(output/"solver-units.csv", output_rows)
    _csv(output/"table-4.2-pilot-spectral.csv", _spectral_table(samples))
    _csv(output/"table-4.3-pilot-scorer.csv", _scorer_table(traces))
    _csv(output/"table-4.4-pilot-comparison.csv", tables)
    _csv(output/"test-candidate-scores.csv", traces)
    _csv(output/"spectral-sampled-labels.csv", samples)
    if upstream["timings"]:
        _csv(output/"selector-observed-context-timing.csv", upstream["timings"])
    _write_json(output/"model-metrics.json", upstream["metrics"])
    resource_stage = _load(s.get("reduction/report.json"))["resource_report"]
    report = {"schema": "pilot-dissertation-export.1", "kind": s.index["kind"], "source_index_sha256": s.index_hash,
              "counts": {"contexts": len(contexts), "primary": len(primary), "ablations": len(ablations)},
              "independent_equation_checks": equation, "paired_solver_analysis": comparison,
              "resources": {"solver_wall_seconds": resource_stage["worker_wall_seconds"],
                            "standalone_per_policy_selection_ms": None, "aws_package_wall_seconds": None,
                            "worker_occupied_seconds": None, "peak_process_mib": None,
                            "budget_reserved_estimate": resource_stage["reserved_estimate"], "billed_cost_usd": None},
              "missing_fields": ["standalone per-policy selection time; available selector timing is shared",
                                 "accepted AWS package timeline and ECS occupied intervals",
                                 "peak process memory and reconciled AWS billing"]}
    _write_json(output/"report.json", report)
    _write_json(output/"manifest.json", {
        "schema": "pilot-dissertation-export-manifest.1", "kind": s.index["kind"],
        "source_index_sha256": s.index_hash, "outputs": {f.name: file_sha256(f) for f in sorted(output.iterdir())},
    })
    return report["counts"]


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="command", required=True)
    pin = sub.add_parser("pin-rehearsal")
    pin.add_argument("artifacts", type=Path)
    pin.add_argument("receipt", type=Path)
    pin.add_argument("index", type=Path)
    run = sub.add_parser("export")
    run.add_argument("artifacts", type=Path)
    run.add_argument("index", type=Path)
    run.add_argument("index_sha256")
    run.add_argument("output", type=Path)
    args = cli.parse_args()
    result = pin_rehearsal(args.artifacts, args.receipt, args.index) if args.command == "pin-rehearsal" else export(
        Sources(args.artifacts, args.index, args.index_sha256), args.output)
    print(json.dumps(result))


if __name__ == "__main__":
    main()

