"""Compile a bounded pilot task graph. Planning only; no AWS or launch authority."""
from __future__ import annotations
import json
from pathlib import Path

from adaptive_rho.analysis.profile import profile_hash, validate_profile
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256


def compile_campaign(profile: dict, primary_plan: list[dict], ablation_plan: list[dict], output: Path) -> dict:
    validate_profile(profile)
    if profile["data_role"] != "pilot_holdout" or output.exists():
        raise ValueError("new holdout campaign output required")
    expected_primary = profile["context_count"]//5 * len(profile["r_values"]) * len(profile["solver_seeds"]) * len(profile["methods"])
    if len(primary_plan) != expected_primary or len(ablation_plan) != 8:
        raise ValueError("primary/ablation unit inventory differs from frozen protocol")
    unit_ids = [u.get("unit_id") for u in primary_plan+ablation_plan]
    if any(not isinstance(x, str) or not x for x in unit_ids) or len(set(unit_ids)) != len(unit_ids):
        raise ValueError("duplicate or invalid unit identity")
    if any(u.get("data_role") != "pilot_holdout" for u in primary_plan):
        raise ValueError("primary campaign cannot mix calibration data")
    starts = []
    def add(kind, stage, **scope):
        starts.append({"start_index": len(starts), "kind": kind, "stage": stage, **scope})
    for stage in ("generation", "evaluation", "training"):
        add("upstream", stage)
    for r in profile["r_values"]:
        add("upstream", "selection", r=r)
    # Frozen unit order is part of the prepared series. Two bounded execution
    # tasks shard logical units; every unit still runs its two DP partitions
    # inside the trusted solver. This fits the verified 8-start/3-execution
    # production campaign instead of inventing a second 192-task controller.
    units = [("primary", unit) for unit in primary_plan] + [("ablation", unit) for unit in ablation_plan]
    for shard in range(profile["maximum_concurrent_workers"]):
        assigned = [{"family": family, "unit_id": unit["unit_id"],
                     "configuration_hash": unit["lineage"]["configuration_hash"],
                     "workload_hash": unit["workload_hash"]}
                    for index, (family, unit) in enumerate(units) if index % profile["maximum_concurrent_workers"] == shard]
        add("solver-shard", "execution", shard=shard, units=assigned)
    add("downstream", "reduction")
    if len(starts) > profile["maximum_task_starts"]:
        raise ValueError("frozen graph exceeds start cap")
    # Retry capacity is a ceiling, never an instruction to retry uncertain work.
    result = {"schema_version": "pilot-campaign-graph.1", "profile_hash": profile_hash(profile),
              "maximum_concurrent_tasks": profile["maximum_concurrent_workers"],
              "maximum_task_starts": profile["maximum_task_starts"], "planned_task_starts": len(starts),
              "retry_slots": profile["maximum_task_starts"]-len(starts), "starts": starts,
              "dependencies": {"evaluation": ["generation"], "training": ["evaluation"],
                               "selection": ["training"], "execution": ["selection"], "reduction": ["execution"]},
              "rules": ["all attempts count, including failed retries", "unknown dispatch is reconciled before retry",
                        "two logical DP partitions execute inside each unit and share its DP store",
                        "two Fargate execution tasks shard units without changing paired identities",
                        "reduction requires terminal outcomes for every unit"],
              "launch_authorized": False, "funding_authorized": False}
    output.mkdir(parents=True, exist_ok=False)
    graph = canonical_bytes(result, indent=2)
    with (output/"campaign-graph.json").open("xb") as stream:
        stream.write(graph)
    manifest = {"schema_version": "pilot-campaign-graph-manifest.1", "graph_sha256": sha256(graph),
                "profile_hash": result["profile_hash"], "planned_task_starts": len(starts),
                "launch_authorized": False}
    with (output/"manifest.json").open("xb") as stream:
        stream.write(canonical_bytes(manifest, indent=2))
    return manifest


def load_plans(primary: Path, ablations: Path):
    return json.loads((primary/"series-plan.json").read_text()), json.loads((ablations/"series-plan.json").read_text())
