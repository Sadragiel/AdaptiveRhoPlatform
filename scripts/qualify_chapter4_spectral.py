"""Paired, standalone Chapter 4.2 spectral comparison on the held-out cohort."""
import argparse
import csv
import json
from pathlib import Path
from statistics import fmean
import time

import numpy as np

from adaptive_rho.spectral.evaluator import (
    CurveContext, candidate_increments, exact_evaluate, sampled_evaluate,
    shared_sample, subgroup_states, tag,
)
from adaptive_rho.spectral.pipeline import (
    atomic_write, canonical_bytes, derive_seed, file_sha256, load_input_manifest,
)


ROOT_SEED = 202612070404
REPEATS = 3
EXACT_LIMIT = 9000
SHORTLIST = 4
MODES = ("exact", "sample_256", "sample_1024", "refine_256_1024")


def score(result):
    if result["status"] != "ok":
        return None
    return result.get("exact_spectral_gap", result.get("sampled_spectral_gap_mean"))


def selected(values):
    eligible = [(index, result) for index, result in values.items() if score(result) is not None]
    eligible.sort(key=lambda pair: (-score(pair[1]), pair[0]))
    return [index for index, _ in eligible]


def measure_sample(context, increments, r, sample_count, indices):
    plans = [shared_sample(context, r, sample_count,
                           derive_seed(ROOT_SEED, context.context_id, r, sample_count, repeat))
             for repeat in range(REPEATS)]
    return {index: sampled_evaluate(context, increments[index], r, plans, 1e-10) for index in indices}


def measure_group(context, candidates, mode):
    r = candidates[0]["r"]
    increments = [candidate_increments(candidate) for candidate in candidates]
    indices = range(len(candidates))
    start = time.perf_counter_ns()
    if mode == "exact":
        points = subgroup_states(context) if context.q <= EXACT_LIMIT else None
        tags = np.fromiter((tag(point, r) for point in points), dtype=np.int64) if points is not None else None
        results = {i: exact_evaluate(context, increments[i], r, EXACT_LIMIT, 1e-10, points, tags) for i in indices}
        levels = [results]
    else:
        initial = 1024 if mode == "sample_1024" else 256
        results = measure_sample(context, increments, r, initial, indices)
        levels = [results]
        if mode == "refine_256_1024":
            shortlist = selected(results)[:SHORTLIST]
            results = measure_sample(context, increments, r, 1024, shortlist) if shortlist else {}
            levels.append(results)
    winner = next(iter(selected(results)), None)
    elapsed = time.perf_counter_ns() - start
    return {
        "elapsed_ns": elapsed,
        "selected_candidate_id": candidates[winner]["candidate_id"] if winner is not None else None,
        "final_scores": {candidates[i]["candidate_id"]: score(item) for i, item in results.items()},
        "levels": [{candidates[i]["candidate_id"]: item for i, item in level.items()} for level in levels],
    }


def aggregate(groups):
    valid = [group for group in groups if all(value is not None for value in group["modes"]["exact"]["final_scores"].values())]
    if not valid:
        raise ValueError("No full-pool exact reference")
    elapsed_base = sum(group["modes"]["exact"]["elapsed_ns"] for group in valid)
    summary = []
    for mode in MODES:
        errors, common_errors = [], []
        levels = [level for group in groups for level in group["modes"][mode]["levels"]]
        attempted = sum(len(level) for level in levels)
        usable = sum(score(item) is not None for level in levels for item in level.values())
        matches = elapsed = 0
        for group in valid:
            modes = group["modes"]
            exact = modes["exact"]
            result = modes[mode]
            elapsed += result["elapsed_ns"]
            matches += result["selected_candidate_id"] == exact["selected_candidate_id"]
            for cid, value in result["final_scores"].items():
                if value is None:
                    continue
                err = abs(value - exact["final_scores"][cid])
                errors.append(err)
                if all(review["final_scores"].get(cid) is not None for review in modes.values()):
                    common_errors.append(err)
        summary.append({"mode": mode, "all_groups": len(groups), "full_reference_groups": len(valid),
                        "time_percent_of_exact": 100 * elapsed / elapsed_base,
                        "paired_candidates": len(errors), "mae_paired": fmean(errors) if errors else None,
                        "common_candidates": len(common_errors),
                        "mae_common": fmean(common_errors) if common_errors else None,
                        "matches": matches, "match_percent": 100 * matches / len(valid),
                        "attempted_candidate_level_evaluations": attempted, "usable": usable,
                        "usable_percent": 100 * usable / attempted if attempted else None})
    return summary


def run(input_dir, output):
    # Qualification mixes no stages or populations. Main-study sizing and
    # treatment selection use a separately frozen manifest.
    manifest, sha = load_input_manifest(input_dir)
    if (manifest.get("expected_contexts"), manifest.get("completed_contexts")) != (40, 40):
        raise ValueError("Expected 40-context qualification source")
    if output.exists():
        raise FileExistsError(output)
    output.mkdir(parents=True)
    groups = []
    for entry in manifest["entries"]:
        context_path = input_dir / entry["context_path"]
        if file_sha256(context_path) != entry["context_sha256"]:
            raise ValueError("Invalid source context digest")
        document = json.loads(context_path.read_bytes())
        if document["split"] != "test":
            continue
        path = input_dir / entry["candidate_path"]
        if file_sha256(path) != entry["candidate_sha256"]:
            raise ValueError("Invalid candidate digest")
        rows = [json.loads(line) for line in path.read_bytes().splitlines()]
        context = CurveContext.from_document(document)
        for r in (8, 16, 32):
            candidates = [item for item in rows if item["r"] == r]
            if (len(candidates) != 32 or len(set(item["candidate_id"] for item in candidates)) != 32 or
                    any(row["context_id"] != context.context_id or row["split"] != "test" for row in candidates)):
                raise ValueError("Incomplete paired candidate pool")
            offset = len(groups) % len(MODES)
            orders = MODES[offset:] + MODES[:offset]
            groups.append({"context_id": context.context_id, "r": r,
                           "candidate_ids": [item["candidate_id"] for item in candidates],
                           "modes": {mode: measure_group(context, candidates, mode) for mode in orders}})
    if len(groups) != 12:
        raise ValueError("Qualification requires four TEST contexts with all three r values")
    records = output / "spectral-raw.json"
    atomic_write(records, canonical_bytes(groups))
    summary = aggregate(groups)
    csv_path = output / "table-4.2-qualification.csv"
    with csv_path.open("x", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=tuple(summary[0]))
        writer.writeheader()
        writer.writerows(summary)
    receipt = {"schema": "chapter4-spectral-comparison.1", "role": "qualification",
               "input_manifest_sha256": sha, "config": {"seed": ROOT_SEED, "repeats": REPEATS,
                                                        "exact_limit": EXACT_LIMIT, "shortlist": SHORTLIST},
               "runner_sha256": file_sha256(Path(__file__)), "groups": len(groups),
               "full_reference_groups": summary[0]["full_reference_groups"],
               "outputs": {p.name: file_sha256(p) for p in (records, csv_path)}}
    atomic_write(output / "manifest.json", canonical_bytes(receipt, indent=2))
    return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input_dir", type=Path)
    parser.add_argument("output_dir", type=Path)
    args = parser.parse_args()
    print(json.dumps(run(args.input_dir, args.output_dir)))
