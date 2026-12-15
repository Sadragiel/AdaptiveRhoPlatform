import json
from pathlib import Path
import pytest
from adaptive_rho.pilot.shards import build
from adaptive_rho.spectral.pipeline import canonical_bytes, sha256

H="sha256:"+"a"*64
def write(root:Path,name:str,value):
    path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(canonical_bytes(value,indent=2));return sha256(path.read_bytes())
def fixture(tmp_path):
    primary,ablation,graph=(tmp_path/x for x in ("primary","ablation","graph"))
    units=[]
    for root,family,ids in ((primary,"primary",range(4)),(ablation,"ablation",range(4,6))):
        rows=[]
        for i in ids:
            settings=f"units/u{i}/settings.json";digest=write(root,settings,{"unit":i})
            rows.append({"unit_id":f"u{i}","data_role":"pilot_holdout","settings_path":settings,"settings_sha256":digest,
                         "workload_hash":H,"lineage":{"configuration_hash":H}})
        write(root,"series-plan.json",rows);units.extend((family,row) for row in rows)
    starts=[]
    for shard in (0,1):
        starts.append({"stage":"execution","shard":shard,"units":[{"family":family,"unit_id":u["unit_id"],
          "configuration_hash":H,"workload_hash":H} for i,(family,u) in enumerate(units) if i%2==shard]})
    write(graph,"campaign-graph.json",{"starts":starts})
    return primary,ablation,graph
def test_shards_cover_units_once_and_rebase_settings(tmp_path):
    primary,ablation,graph=fixture(tmp_path);result=build(primary,ablation,graph,tmp_path/"out")
    rows=[json.loads((tmp_path/f"out/shard-{i}.json").read_text()) for i in (0,1)]
    assert result["unit_count"]==6 and {u["unit_id"] for shard in rows for u in shard}=={f"u{i}" for i in range(6)}
    assert all(u["settings_path"].startswith("units/") for shard in rows for u in shard)
    assert all((tmp_path/"out"/u["settings_path"]).is_file() for shard in rows for u in shard)
    assert result["execution_authorized"] is False
def test_shards_reject_changed_settings_and_overwrite(tmp_path):
    primary,ablation,graph=fixture(tmp_path);(primary/"units/u0/settings.json").write_text("{}")
    with pytest.raises(ValueError,match="changed"):build(primary,ablation,graph,tmp_path/"bad")
    primary,ablation,graph=fixture(tmp_path/"fresh");build(primary,ablation,graph,tmp_path/"once")
    with pytest.raises(ValueError,match="new"):build(primary,ablation,graph,tmp_path/"once")
