"""Independent pilot shard collection and scientific reduction.

This reads immutable worker outcomes; it cannot launch, retry, fund or accept a
cloud stage. Delayed AWS billing remains separate from the reserved estimate.
"""
from __future__ import annotations
import json
from pathlib import Path

from adaptive_rho.analysis.pilot import analyze
from adaptive_rho.pilot.validation import verify_outcomes
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256


def build(project: Path, primary: Path, ablations: Path, shards: list[Path], output: Path,
          cost_estimate: dict) -> dict:
    project = project.resolve(strict=True)
    primary, ablations = primary.resolve(strict=True), ablations.resolve(strict=True)
    output = output.resolve()
    shards = [p.resolve(strict=True) for p in shards]
    boundary = project/"artifacts"
    if output.exists() or len(shards) != 2 or any(boundary not in p.parents for p in (primary,ablations,*shards,output)):
        raise ValueError("bounded artifact paths and two new shards required")
    rows=[]
    for path in shards:
        if path.stat().st_size > 64*1024*1024:
            raise ValueError("pilot shard result exceeds bound")
        value=json.loads(path.read_text())
        if not isinstance(value,list) or not 1 <= len(value) <= 44:
            raise ValueError("invalid shard result inventory")
        rows.extend(value)
    if len({row.get("unit_id") for row in rows}) != len(rows):
        raise ValueError("duplicate pilot outcome across shards")
    primary_plan=json.loads((primary/"series-plan.json").read_text())
    ablation_plan=json.loads((ablations/"series-plan.json").read_text())
    primary_ids={u["unit_id"] for u in primary_plan};ablation_ids={u["unit_id"] for u in ablation_plan}
    if set(primary_ids)&set(ablation_ids) or {r.get("unit_id") for r in rows} != primary_ids|ablation_ids:
        raise ValueError("shards do not cover exact frozen pilot inventory")
    primary_rows=[r for r in rows if r["unit_id"] in primary_ids]
    ablation_rows=[r for r in rows if r["unit_id"] in ablation_ids]
    equation={"primary":verify_outcomes(project,primary,primary_rows),
              "ablations":verify_outcomes(project,ablations,ablation_rows)}
    analysis=analyze(primary_rows,baseline="random_static",expected_units=primary_plan,data_role="pilot_holdout")
    statuses={name:sum(r["status"]==name for r in rows) for name in ("success","timeout","work_limit","error")}
    resource={"logical_steps":sum(int(r.get("logical_steps",0)) for r in rows),
              "worker_wall_seconds":sum(float(r.get("wall_seconds",0)) for r in rows),
              "units":len(rows),"statuses":statuses,
              "billing_usd":None,"billing_verified":False,
              "reservation_is_billed_cost":False,"reserved_estimate":cost_estimate}
    report={"schema_version":"pilot-result-bundle.1","data_role":"pilot_holdout",
            "analysis":analysis,"equation_validation":equation,"resource_report":resource,
            "ablations":{"units":len(ablation_rows),"outcomes":[{"unit_id":r["unit_id"],"method":r["method"],"status":r["status"],
              "first_verified_seconds":r.get("first_verified_seconds"),"wall_seconds":r["wall_seconds"]} for r in ablation_rows]},
            "limitations":["AWS billing is delayed and is not inferred from reservation.",
              "Eight holdout contexts provide descriptive pilot evidence, not confirmatory significance.",
              "Scaling/resource effects are reported separately from spectral/mathematical selection effects."],
            "sources":{"primary_plan":file_sha256(primary/"series-plan.json"),
              "ablation_plan":file_sha256(ablations/"series-plan.json"),
              "shards":[file_sha256(p) for p in shards]}}
    raw=canonical_bytes(report,indent=2)
    manifest={"schema_version":"pilot-result-manifest.1","report_sha256":sha256(raw),
              "primary_units":len(primary_rows),"ablation_units":len(ablation_rows),
              "independently_solved":equation["primary"]["independently_solved"]+equation["ablations"]["independently_solved"],
              "acceptance_required":True}
    output.mkdir(parents=True,exist_ok=False)
    with (output/"report.json").open("xb") as stream:stream.write(raw)
    with (output/"manifest.json").open("xb") as stream:stream.write(canonical_bytes(manifest,indent=2))
    return manifest
