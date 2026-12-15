"""Create two immutable execution-shard plans from prepared pilot units.

Pure filesystem preparation: no solver, AWS, dispatch, funding or acceptance.
"""
from __future__ import annotations
import json
from pathlib import Path

from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256


def build(primary: Path, ablations: Path, graph: Path, output: Path) -> dict:
    primary, ablations, graph, output = (p.resolve(strict=True) if p != output else p.resolve()
                                           for p in (primary, ablations, graph, output))
    if output.exists():
        raise ValueError("new immutable shard output required")
    primary_units = json.loads((primary/"series-plan.json").read_text())
    ablation_units = json.loads((ablations/"series-plan.json").read_text())
    campaign = json.loads((graph/"campaign-graph.json").read_text())
    source = {u["unit_id"]:("primary", u) for u in primary_units}
    source.update({u["unit_id"]:("ablation", u) for u in ablation_units})
    execution = [s for s in campaign["starts"] if s["stage"] == "execution"]
    if len(execution) != 2 or set(source) != {x["unit_id"] for s in execution for x in s["units"]}:
        raise ValueError("campaign graph does not cover exact prepared unit inventory")
    documents = {}
    for start in execution:
        shard = start["shard"]
        if shard not in (0, 1):
            raise ValueError("invalid execution shard")
        rows = []
        for reference in start["units"]:
            family, unit = source[reference["unit_id"]]
            if reference["family"] != family or reference["configuration_hash"] != unit["lineage"]["configuration_hash"] or reference["workload_hash"] != unit["workload_hash"]:
                raise ValueError("shard reference differs from prepared unit")
            root = primary if family == "primary" else ablations
            settings = root/unit["settings_path"]
            if file_sha256(settings) != unit["settings_sha256"]:
                raise ValueError("prepared unit settings changed")
            local_settings=f"units/{unit['unit_id']}/settings.json"
            if local_settings in documents and sha256(documents[local_settings]) != unit["settings_sha256"]:
                raise ValueError("duplicate unit settings identity")
            documents[local_settings]=settings.read_bytes()
            rows.append({**unit, "settings_path": local_settings})
        documents[f"shard-{shard}.json"] = canonical_bytes(rows, indent=2)
    manifest = {"schema_version":"pilot-execution-shards.1",
                "graph_sha256":file_sha256(graph/"campaign-graph.json"),
                "primary_plan_sha256":file_sha256(primary/"series-plan.json"),
                "ablation_plan_sha256":file_sha256(ablations/"series-plan.json"),
                "files":{name:sha256(data) for name,data in documents.items()},
                "unit_count":len(source),"execution_authorized":False}
    output.mkdir(parents=True, exist_ok=False)
    for name,data in documents.items():
        path=output/name;path.parent.mkdir(parents=True,exist_ok=True)
        with path.open("xb") as stream: stream.write(data)
    with (output/"manifest.json").open("xb") as stream: stream.write(canonical_bytes(manifest, indent=2))
    return manifest
