"""Read-only scientific analysis inputs; immutable output, no solver/cloud calls."""
from __future__ import annotations

import argparse
from html import escape
import json
from pathlib import Path

from adaptive_rho.analysis.pilot import analyze
from adaptive_rho.pilot.materialize import checked_file
from adaptive_rho.pilot.validation import verify_outcomes
from adaptive_rho.selection.selector import checked_manifest, checked_model
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256


def build(project: Path, series: Path, labels: Path, model: Path, output: Path, *, rehearsal: Path | None = None) -> dict:
    project = project.resolve(strict=True)
    series, labels, model, output = (p.resolve() for p in (series, labels, model, output))
    if any(project/"artifacts" not in p.parents for p in (series, labels, model, output)) or output.exists():
        raise ValueError("new artifact output and scoped input paths required")
    profile = json.loads((series/"profile.json").read_text())
    plan = json.loads((series/"series-plan.json").read_text())
    raw_path = series/"local-rehearsal-results.json"
    if profile["data_role"] != "calibration":
        raise ValueError("this collector currently accepts calibration receipts only; cloud pilot collector pending")
    rows = json.loads(raw_path.read_text())
    timing = None
    if rehearsal is not None:
        rehearsal = rehearsal.resolve(strict=True)
        if project/"artifacts" not in rehearsal.parents or series != rehearsal/"series" or labels != rehearsal/"labels" or model != rehearsal/"model":
            raise ValueError("timing bundle differs from report sources")
        from adaptive_rho.pilot.timing import calibration_timings
        timing = calibration_timings(rehearsal)
    equation = verify_outcomes(project, series, rows)
    analysis = analyze(rows, baseline="random_static", expected_units=plan, data_role=profile["data_role"])
    label_manifest, label_hash = checked_manifest(labels)
    _, model_manifest, model_hash = checked_model(model)
    if any(r["lineage"]["label_manifest"] != label_hash or r["lineage"]["model_manifest"] != model_hash for r in rows):
        raise ValueError("report label/model lineage mismatch")
    label_rows = {}
    for entry in label_manifest["entries"]:
        for line in checked_file(labels, entry["label_path"], entry["label_sha256"]).read_text().splitlines():
            if line:
                row = json.loads(line)
                if row["candidate_id"] in label_rows:
                    raise ValueError("duplicate label")
                label_rows[row["candidate_id"]] = row
    model_metrics = json.loads(checked_file(model, "metrics.json", model_manifest["artifacts"]["metrics.json"]["sha256"]).read_text())
    joined = []
    units = {u["unit_id"]: u for u in plan}
    for row in rows:
        unit = units[row["unit_id"]]
        settings = json.loads(checked_file(series, unit["settings_path"], unit["settings_sha256"]).read_text())
        policy = json.loads(checked_file(project, settings["selected_policy_path"], row["lineage"]["native_policy_sha256"]).read_text())
        candidate = policy["walk_configuration"]["candidate_id"]
        label = label_rows[candidate]
        if label["context_id"] != row["context_id"] or label["r"] != row["r"]:
            raise ValueError("solver/spectral comparison context mismatch")
        metrics = row.get("native_metrics")
        costs = None if not metrics else {k.removesuffix("_ticks")+"_seconds": metrics[k]/metrics["stopwatch_frequency"]
            for k in ("group_ticks", "normalization_ticks", "tag_ticks")}
        joined.append({"unit_id": row["unit_id"], "context_id": row["context_id"], "method": row["method"],
            "candidate_id": candidate, "exact_reduced_gap": label["exact_result"]["exact_spectral_gap"],
            "status": row["status"], "first_verified_seconds": row["first_verified_seconds"],
            "wall_seconds": row["wall_seconds"], "logical_steps": row["logical_steps"],
            "setup_seconds": row.get("setup_seconds"), "unit_wall_seconds": row.get("unit_wall_seconds"),
            "drain_after_verification_seconds": row.get("drain_after_verification_seconds"),
            "instrumented_worker_time": costs})
    report = {"schema_version": "pilot-calibration-report.1", "data_role": "calibration", "analysis": analysis,
              "equation_validation": equation, "scorer_metrics": model_metrics, "spectral_vs_solver": joined, "timing": timing,
              "cost": {"status": "NOT_MEASURED", "reason": "local synthetic controller cost is not AWS billing"},
              "limitations": ["No independent-sample correlation p-value: candidates and seeds share contexts.",
                              "Instrumented worker times overlap across workers; do not stack as wall-time fractions.",
                              "This calibration report is not a dissertation pilot result."],
              "source_hashes": {"raw": file_sha256(raw_path), "plan": file_sha256(series/"series-plan.json"),
                                "labels": label_hash, "model": model_hash}}
    maximum = max((r["first_verified_seconds"] or 0 for r in joined), default=1) or 1
    colors = dict(zip(sorted(analysis["summaries"]), ("#005f73", "#9b2226", "#ee9b00", "#6a4c93", "#2b9348"), strict=True))
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500">',
           '<rect width="900" height="500" fill="white"/>',
           '<text x="40" y="28" font-family="sans-serif">Calibration only: reduced gap vs verified solver observation</text>',
           '<path d="M60 55V390H680" fill="none" stroke="black"/>',
           '<text x="60" y="420" font-family="sans-serif">Reduced gap: 0 to 1; y = seconds (0 to '+f'{maximum:.5f}'+')</text>']
    for r in joined:
        if r["status"] == "success":
            x, y = 60+620*r["exact_reduced_gap"], 390-325*r["first_verified_seconds"]/maximum
            svg.append(f'<circle cx="{x:.3f}" cy="{y:.3f}" r="4" fill="{colors[r["method"]]}"><title>{escape(r["unit_id"])}</title></circle>')
    for i, (method, color) in enumerate(colors.items()):
        svg.append(f'<text x="700" y="{80+i*30}" fill="{color}" font-family="sans-serif" font-size="12">{escape(method)}</text>')
    svg.append('<text x="40" y="465" font-family="sans-serif" font-size="12">Unsolved outcomes retained in JSON; no significance or positive-uplift claim.</text></svg>')
    output.mkdir(parents=True, exist_ok=False)
    documents = {"report.json": canonical_bytes(report, indent=2), "spectral-vs-solver.svg": ("\n".join(svg)+"\n").encode()}
    for name, data in documents.items():
        with (output/name).open("xb") as stream:
            stream.write(data)
    manifest = {"schema_version": "pilot-report-bundle.1", "data_role": "calibration",
                "files": {name: sha256(data) for name, data in documents.items()}, "sources": report["source_hashes"]}
    with (output/"manifest.json").open("xb") as stream:
        stream.write(canonical_bytes(manifest, indent=2))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("project", "series", "labels", "model", "output"):
        parser.add_argument("--"+name, type=Path, required=True)
    parser.add_argument("--rehearsal", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.project, args.series, args.labels, args.model, args.output, rehearsal=args.rehearsal), sort_keys=True))


if __name__ == "__main__":
    main()
