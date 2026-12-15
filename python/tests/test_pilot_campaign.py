import json
import pytest
from adaptive_rho.pilot.campaign import compile_campaign


def profile():
    return {"schema_version":"pilot-profile.1","data_role":"pilot_holdout","root_seed":1,"context_count":20,
      "minimum_field_bits":9,"maximum_field_bits":13,"minimum_subgroup_bits":5,"maximum_subgroup_bits":13,
      "r_values":[8],"pool_size_per_context_per_r":4,"train_seeds":[17,29,43],"epochs":2,
      "solver_seeds":[7619],"methods":["random_static","spectral_static","neural_static","refined_static","refined_adaptive"],
      "unit_deadline_seconds":120,"maximum_task_starts":8,"maximum_concurrent_workers":2,
      "maximum_artifact_bytes":134217728,"arithmetic_max_bits":255,"negation_canonicalization":False,
      "non_backtracking":False,"floyd_enabled":False}


def unit(i, role="pilot_holdout"):
    return {"unit_id":f"u{i}","data_role":role,"workload_hash":"sha256:"+"b"*64,
            "lineage":{"configuration_hash":"sha256:"+f"{i:064x}"}}


def test_graph_shards_every_unit_into_production_compatible_execution_tasks(tmp_path):
    p=profile(); primary=[unit(i) for i in range(20)]; ablations=[unit(100+i) for i in range(8)]
    result=compile_campaign(p,primary,ablations,tmp_path/"graph")
    graph=json.loads((tmp_path/"graph/campaign-graph.json").read_text())
    assert graph["planned_task_starts"] == 7  # 4 upstream + 2 solver shards + reduction
    assert graph["retry_slots"] == 1 and graph["maximum_concurrent_tasks"] == 2
    assert len({s["start_index"] for s in graph["starts"]}) == 7
    execution=[s for s in graph["starts"] if s["stage"]=="execution"]
    assert [len(s["units"]) for s in execution] == [14,14]
    assert {u["unit_id"] for s in execution for u in s["units"]} == {f"u{i}" for i in range(20)}|{f"u{100+i}" for i in range(8)}
    assert result["graph_sha256"].startswith("sha256:")


def test_graph_rejects_missing_units_mixed_data_and_overwrite(tmp_path):
    p=profile(); primary=[unit(i) for i in range(20)]; ablations=[unit(100+i) for i in range(8)]
    with pytest.raises(ValueError,match="inventory"):
        compile_campaign(p,primary[:-1],ablations,tmp_path/"missing")
    primary[0]["data_role"]="calibration"
    with pytest.raises(ValueError,match="mix"):
        compile_campaign(p,primary,ablations,tmp_path/"mixed")
    primary[0]["data_role"]="pilot_holdout";compile_campaign(p,primary,ablations,tmp_path/"once")
    with pytest.raises(ValueError,match="new"):
        compile_campaign(p,primary,ablations,tmp_path/"once")
