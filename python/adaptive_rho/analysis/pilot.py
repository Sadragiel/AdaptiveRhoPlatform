"""Offline paired/context-cluster analysis. No cloud clients or solver reruns."""
from __future__ import annotations

from collections import defaultdict
import math
import numpy as np


def analyze(rows: list[dict], *, baseline: str, seed: int = 20260918,
            bootstrap_repeats: int = 4000, expected_units: list[dict] | None = None,
            data_role: str = "pilot_holdout") -> dict:
    if data_role not in ("pilot_holdout", "calibration"):
        raise ValueError("unsupported analysis data role")
    if not rows or not 100 <= bootstrap_repeats <= 100_000:
        raise ValueError("nonempty bounded analysis required")
    indexed = {}
    methods = sorted({r["method"] for r in rows})
    if baseline not in methods or len(methods) < 2:
        raise ValueError("baseline and comparison required")
    for row in rows:
        if row.get("data_role") != data_role:
            raise ValueError("smoke/calibration/fault data cannot enter pilot analysis")
        if row.get("r") not in (8, 16, 32, 64):
            raise ValueError("explicit r required")
        key = (row["context_id"], row["r"], row["paired_seed"], row["method"])
        if key in indexed:
            raise ValueError("duplicate paired outcome")
        status = row["status"]
        if status not in ("success", "timeout", "work_limit", "error"):
            raise ValueError("unknown status")
        limit = row["deadline_seconds"]
        wall = row["wall_seconds"]
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (limit, wall)) or limit <= 0 or wall < 0:
            raise ValueError("invalid timing bounds")
        first = row.get("first_verified_seconds")
        if status == "success" and (not isinstance(first, (int, float)) or not math.isfinite(first) or
                                     first < 0 or first > min(limit, wall) or row.get("verified") is not True):
            raise ValueError("success must have an independently verified bounded first observation")
        if status != "success" and (first is not None or row.get("verified") is True):
            raise ValueError("censored result cannot masquerade as a solution")
        if not row.get("workload_hash") or not row.get("lineage"):
            raise ValueError("workload and provenance required")
        indexed[key] = row
    if expected_units is not None:
        expected_keys = {(u["context_id"], u["r"], u["paired_seed"], u["method"]) for u in expected_units}
        if len(expected_keys) != len(expected_units) or expected_keys != set(indexed):
            raise ValueError("observations do not exactly cover the frozen series plan")
    units = sorted({(r["context_id"], r["r"], r["paired_seed"]) for r in rows})
    for context, r_value, pair_seed in units:
        group = [indexed.get((context, r_value, pair_seed, method)) for method in methods]
        if any(r is None for r in group):
            raise ValueError("missing pair: collect or explicitly record timeout/error, never silently drop")
        if len({r["deadline_seconds"] for r in group}) != 1 or len({r["workload_hash"] for r in group}) != 1:
            raise ValueError("paired methods must share workload and censoring horizon")
    contexts = sorted({u[0] for u in units})
    # All outcomes stay in a bounded score. Errors are assigned the horizon but
    # separately reported: this is not a Kaplan-Meier treatment of errors.
    def score(row):
        return row["first_verified_seconds"] if row["status"] == "success" else row["deadline_seconds"]
    summaries = {}
    for method in methods:
        group = [r for r in rows if r["method"] == method]
        context_scores = [np.mean([score(r) for r in group if r["context_id"] == c]) for c in contexts]
        summaries[method] = {"runs": len(group), "contexts": len(contexts),
            "success": sum(r["status"] == "success" for r in group),
            "timeout": sum(r["status"] == "timeout" for r in group),
            "work_limit": sum(r["status"] == "work_limit" for r in group),
            "error": sum(r["status"] == "error" for r in group),
            "context_weighted_capped_seconds": float(np.mean(context_scores)),
            "total_wall_seconds": sum(r["wall_seconds"] for r in group)}
    rng = np.random.Generator(np.random.PCG64(seed))
    comparisons = []
    # Exploratory family-adjusted percentile intervals; no significance claim.
    tail = 0.05 / (2 * (len(methods) - 1))
    for method in (m for m in methods if m != baseline):
        deltas = defaultdict(list)
        for context, r_value, pair_seed in units:
            deltas[context].append(score(indexed[context, r_value, pair_seed, method]) - score(indexed[context, r_value, pair_seed, baseline]))
        values = np.array([np.mean(deltas[c]) for c in contexts])
        estimates = np.mean(values[rng.integers(len(values), size=(bootstrap_repeats, len(values)))], axis=1)
        interval = [float(v) for v in np.quantile(estimates, [tail, 1-tail])] if len(values) >= 3 else None
        loo = [float(np.mean(np.delete(values, i))) for i in range(len(values))] if len(values) > 1 else []
        comparisons.append({"method": method, "baseline": baseline, "contexts": len(values),
            "mean_paired_context_delta_seconds": float(values.mean()), "negative_favors_method": True,
            "exploratory_family_adjusted_interval": interval,
            "leave_one_context_out_range": [min(loo), max(loo)] if loo else None,
            "context_deltas": dict(zip(contexts, values.tolist(), strict=True))})
    return {"schema_version": "pilot-analysis.1", "data_role": data_role, "endpoint": "time_to_local_verified_observation_capped_at_common_deadline",
        "inference_unit": "context", "seed": seed, "bootstrap_repeats": bootstrap_repeats,
        "multiplicity": "Bonferroni tails across declared baseline comparisons; exploratory percentile bootstrap",
        "limitations": ["Small-context pilot: intervals are descriptive, not confirmatory significance.",
                        "Errors and exhausted work limits receive the horizon penalty and remain separately counted; this score is not survival analysis.",
                        "Local verified observation is not the globally earliest cloud collision timestamp.",
                        "Selection/training/orchestration costs must be reported separately from solver time."],
        "summaries": summaries, "comparisons": comparisons}


def main() -> None:
    import argparse
    import json
    from pathlib import Path
    from html import escape
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("raw", type=Path)
    parser.add_argument("series_plan", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline", default="random_static")
    parser.add_argument("--data-role", choices=("pilot_holdout", "calibration"), default="pilot_holdout")
    args = parser.parse_args()
    if args.raw.stat().st_size > 128*1024*1024 or args.series_plan.stat().st_size > 16*1024*1024:
        raise ValueError("analysis input exceeds its envelope")
    rows = json.loads(args.raw.read_text(encoding="utf-8"))
    plan = json.loads(args.series_plan.read_text(encoding="utf-8"))
    if any(u.get("data_role") != args.data_role for u in plan):
        raise ValueError("series plan data role differs from analysis")
    report = analyze(rows, baseline=args.baseline, expected_units=plan, data_role=args.data_role)
    # New report directory only: do not silently replace an accepted analysis.
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "analysis.json").write_text(json.dumps(report, indent=2, allow_nan=False)+"\n", encoding="utf-8")
    title = "Calibration rehearsal — NOT scientific pilot" if args.data_role == "calibration" else "Preliminary pilot comparison"
    table = ["# "+title, "", "Context is the independent unit; errors and timeouts are retained.", "",
             "| Method | Success | Timeout | Work limit | Error | Context-weighted capped seconds |", "|---|---:|---:|---:|---:|---:|"]
    bars = ['<svg xmlns="http://www.w3.org/2000/svg" width="900" height="420" viewBox="0 0 900 420">',
            '<rect width="900" height="420" fill="white"/>',
            f'<text x="20" y="30" font-family="sans-serif" font-size="18">{escape(title)}</text>']
    maximum = max(v["context_weighted_capped_seconds"] for v in report["summaries"].values()) or 1
    for i, (method, v) in enumerate(report["summaries"].items()):
        table.append(f'| {method} | {v["success"]} | {v["timeout"]} | {v["work_limit"]} | {v["error"]} | {v["context_weighted_capped_seconds"]:.6f} |')
        y = 65+i*48
        width = 440*v["context_weighted_capped_seconds"]/maximum
        bars.extend([f'<text x="20" y="{y+19}" font-family="sans-serif" font-size="14">{escape(method)}</text>',
                     f'<rect x="220" y="{y}" width="{width:.3f}" height="27" fill="#246a91"/>',
                     f'<text x="{230+width:.3f}" y="{y+19}" font-family="sans-serif" font-size="14">{v["context_weighted_capped_seconds"]:.4f} s</text>'])
    bars.extend(['<text x="20" y="390" font-family="sans-serif" font-size="12">Timeout/error penalty = deadline; not a claim of statistical significance.</text>', '</svg>'])
    (args.output / "comparison.svg").write_text("\n".join(bars)+"\n", encoding="utf-8")
    (args.output / "summary.md").write_text("\n".join(table)+"\n\n"+"\n".join("- "+x for x in report["limitations"])+"\n", encoding="utf-8")


if __name__ == "__main__":
    main()
