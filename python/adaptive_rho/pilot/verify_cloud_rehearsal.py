"""Replay trusted pilot semantic validation over a local full-graph rehearsal."""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

from adaptive_rho.analysis.profile import profile_hash
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot_cloud_validator import verify_pilot_chain
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.spectral.pipeline import canonical_bytes

STAGES=("generation","evaluation","training","selection","execution","reduction")


def _files(root:Path)->dict[str,bytes]:
    return {p.relative_to(root).as_posix():p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def verify(root:Path,protocol:Path,cost_path:Path)->dict:
    root=root.resolve(strict=True);profile=json.loads(protocol.resolve(strict=True).read_text())
    profile.update(data_role="pilot_holdout",root_seed=202609180146,pool_size_per_context_per_r=4,epochs=2)
    campaign="v2-prepilot-fixture-20260918";capsule={"schema_version":"pilot-cloud-capsule.1","experiment_id":campaign,
        "profile":profile,"profile_hash":profile_hash(profile),"compiled_settings":compile_settings(profile,"artifacts/pilot",campaign)}
    capsule_bytes=canonical_bytes(capsule);cost=json.loads(cost_path.resolve(strict=True).read_text())
    from adaptive_rho.spectral.pipeline import file_sha256
    cost["source_envelope_sha256"]=file_sha256(protocol.resolve(strict=True).parents[0]/"cost-envelope-draft-v1.json")
    reduction_scope=canonical_bytes({"schema_version":"pilot-reduction-dispatch.1","capsule":capsule,"cost_estimate":cost})
    upstream=root/"upstream/artifacts/pilot";stage_files={
      "generation":_files(upstream/"generation"),"evaluation":_files(upstream/"labels"),
      "training":_files(upstream/"model"),"selection":_files(upstream/"selection-r8"),
      "reduction":_files(root/"reduction/artifacts/reduction")}
    receipts={"generation":"generation","evaluation":"evaluation","training":"training","selection":"selection-r8"}
    for stage,name in receipts.items():stage_files[stage]["pilot-stage-receipt.json"]=(upstream/f"{name}-receipt.json").read_bytes()
    execution={}
    for path,data in _files(root/"worker-0/artifacts/pilot-execution").items():
        if not (path.startswith("shards/pilot-shard-") and path.endswith("-results.json")):execution[f"prepared/{path}"]=data
    for shard in (0,1):execution[f"results/pilot-shard-{shard}-results.json"]=(root/f"worker-{shard}/artifacts/pilot-execution/shards/pilot-shard-{shard}-results.json").read_bytes()
    execution["execution-attempts.json"]=canonical_bytes({"schema_version":"2.0.0","stage":"execution","experiment_id":campaign,
        "configuration_hash":"sha256:"+"c"*64,"members":[{"attempt":f"execution-{i}"} for i in range(2)]})
    execution["pilot-execution-index.json"]=canonical_bytes({"schema_version":"pilot-execution-index.1","profile_hash":capsule["profile_hash"],"shards":[0,1]})
    execution["manifest.json"]=canonical_bytes({"schema_version":"pilot-execution-aggregate.1","stage":"execution","experiment_id":campaign,
        "configuration_hash":"sha256:"+"c"*64,"profile_hash":capsule["profile_hash"],"shards":2,"units":88,"complete":True,"host_acceptance_required":True})
    stage_files["execution"]=execution
    configuration_hash="sha256:"+"c"*64;image="sha256:"+"d"*64;refs=[];objects={}
    for stage in STAGES:
        prefix=f"jobs/v2/{stage}/{campaign}/{configuration_hash[7:]}";listed=[]
        for path,data in stage_files[stage].items():
            key=prefix+"/objects/"+_sha(data)[7:];objects[(key,"v1")]=data
            listed.append({"path":path,"key":key,"version_id":"v1","sha256":_sha(data),"bytes":len(data)})
        outer={"schema_version":"2.0.0","stage":stage,"experiment_id":campaign,"configuration_hash":configuration_hash,
               "image_digest":image,"dependencies":copy.deepcopy(refs),"files":listed}
        data=json.dumps(outer,separators=(",",":")).encode();key=prefix+"/manifest.json";objects[(key,"v1")]=data
        refs.append({"stage":stage,"experiment_id":campaign,"configuration_hash":configuration_hash,"key":key,"version_id":"v1","sha256":_sha(data)})
    accepted=[];results=[];execution_checks=[]
    def read(key,version,cap):
        data=objects[(key,version)]
        if len(data)>cap:raise ValueError("local replay cap exceeded")
        return data
    for index,stage in enumerate(STAGES):
        def check(value):
            if value!=accepted:raise ValueError("local accepted lineage mismatch")
        result=verify_pilot_chain(refs[:index+1],read,stage=stage,campaign=campaign,configuration_hash=configuration_hash,
          images={s:image for s in STAGES[:index+1]},capsule_bytes=reduction_scope if stage=="reduction" else capsule_bytes,
          check_accepted=check,check_execution=lambda ref,files:execution_checks.append((ref,len(files))),check_deadline=lambda:None)
        results.append(result);accepted.append(refs[index])
    if len(execution_checks)!=1 or results[-1]["units"]!=88:raise ValueError("pilot semantic replay incomplete")
    evidence={"schema_version":"prepilot-semantic-replay.1","stages":6,"units":88,"execution_checks":1,
              "independently_solved":results[4]["independently_solved"],"status":"PASS","aws_calls":0}
    (root/"semantic-validation.json").write_bytes(canonical_bytes(evidence,indent=2));return evidence


def main()->None:
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--root",type=Path,required=True);p.add_argument("--protocol",type=Path,required=True);p.add_argument("--cost",type=Path,required=True)
    a=p.parse_args();print(json.dumps(verify(a.root,a.protocol,a.cost),sort_keys=True))


if __name__=="__main__":main()
