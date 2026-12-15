"""Freeze local pilot settings and resolver inputs; never publish or launch."""
from __future__ import annotations

import argparse
import base64
import copy
import json
from pathlib import Path

from adaptive_rho.analysis.profile import profile_hash, validate_profile
from adaptive_rho.pilot.cost_contract import check_commissioning_cost
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256

STAGES=("generation","evaluation","training","selection","execution","reduction")


def _write(path:Path,data:bytes)->None:
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open("xb") as stream:stream.write(data)


def build(project:Path,profile_path:Path,cost_path:Path,campaign:str,output:Path)->dict:
    project=project.resolve(strict=True);profile_path=profile_path.resolve(strict=True);cost_path=cost_path.resolve(strict=True)
    output=output.resolve()
    if output.exists() or project/"artifacts" not in output.parents or not campaign.startswith("v2-"):
        raise ValueError("fresh bounded v2 release output required")
    profile=json.loads(profile_path.read_text());validate_profile(profile)
    if profile["data_role"]!="pilot_holdout" or profile["maximum_task_starts"]!=8:
        raise ValueError("final holdout profile with eight-start envelope required")
    cost=json.loads(cost_path.read_text())
    if cost.get("schema_version")=="pilot-cost-estimate.2":
        check_commissioning_cost(cost,campaign,profile_hash(profile))
    else:
        if cost.get("schema_version")!="pilot-cost-estimate.1" or cost.get("pilot_reservation_micro_usd")!=465090 or cost.get("billing_verified") is not False:
            raise ValueError("reviewed offline pilot estimate required")
        envelope=project/"configs/pilot/cost-envelope-draft-v1.json"
        cost=copy.deepcopy(cost);cost["source_envelope_sha256"]=file_sha256(envelope)
    compiled=compile_settings(profile,"artifacts/pilot",campaign)
    capsule={"schema_version":"pilot-cloud-capsule.1","experiment_id":campaign,"profile":profile,
             "profile_hash":profile_hash(profile),"compiled_settings":compiled}
    capsule_bytes=canonical_bytes(capsule)
    reduction={"schema_version":"pilot-reduction-dispatch.1","capsule":capsule,"cost_estimate":cost}
    setting_bytes={s:capsule_bytes for s in STAGES[:4]}
    setting_bytes["execution-0"]=canonical_bytes({"schema_version":"pilot-execution-dispatch.1","shard":0,"capsule":capsule})
    setting_bytes["execution-1"]=canonical_bytes({"schema_version":"pilot-execution-dispatch.1","shard":1,"capsule":capsule})
    setting_bytes["reduction"]=canonical_bytes(reduction)
    configuration_hash=sha256(canonical_bytes({"capsule_sha256":sha256(capsule_bytes),
        "cost_estimate_sha256":sha256(canonical_bytes(cost)),"topology":"pilot-seven-start-two-shard.1"}))
    output.mkdir(parents=True,exist_ok=False);_write(output/"capsule.json",capsule_bytes)
    objects=[]
    for name,data in setting_bytes.items():
        stage="execution" if name.startswith("execution-") else name
        file=f"settings/{name}.json";_write(output/file,data);digest=sha256(data)
        objects.append({"stage":stage,"file":file,"key":f"jobs/v2/{stage}/{campaign}/{configuration_hash[7:]}/settings/{digest[7:]}",
                        "sha256":digest,"bytes":len(data),"version_id":None})
    source_files=sorted((project/"python/adaptive_rho").rglob("*.py"))
    source_hash=sha256(canonical_bytes({p.relative_to(project).as_posix():file_sha256(p) for p in source_files}))
    scope_input={"schema_version":"pilot-validator-scope-input.1","campaign":campaign,
        "configuration_hash":configuration_hash,"policy":"pilot-v1","cloud_execution":True,
        "source_hash":source_hash,"stage_images":{s:None for s in STAGES},
        "settings":{s:base64.b64encode(setting_bytes[s]).decode() for s in (*STAGES[:4],"reduction")},
        "settings_hashes":{s:sha256(setting_bytes[s]) for s in (*STAGES[:4],"reduction")},
        "resolution_required":"replace stage_images only with exact published ECR manifest digests, then canonicalize and hash"}
    _write(output/"validator-scope-input.json",canonical_bytes(scope_input,indent=2))
    release_schema="pilot-release-bundle.2" if cost["schema_version"]=="pilot-cost-estimate.2" else "pilot-release-bundle.1"
    manifest={"schema_version":release_schema,"campaign":campaign,"configuration_hash":configuration_hash,
        "profile_hash":capsule["profile_hash"],"profile_source_sha256":file_sha256(profile_path),
        "cost_source_sha256":file_sha256(cost_path),"capsule_sha256":sha256(capsule_bytes),"settings":objects,
        "task_starts":{"normal":7,"maximum_including_reconciliation":8,"concurrency":2},
        "local_images_required":["pilot-python","pilot-execution"],"published":False,"deployed":False,
        "financial_pass":False,"launch_authorized":False,"aws_calls":0}
    _write(output/"manifest.json",canonical_bytes(manifest,indent=2))
    return manifest


def main()->None:
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--project",type=Path,required=True)
    parser.add_argument("--profile",type=Path,required=True);parser.add_argument("--cost",type=Path,required=True)
    parser.add_argument("--campaign",required=True);parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args();print(json.dumps(build(args.project,args.profile,args.cost,args.campaign,args.output),sort_keys=True))


if __name__=="__main__":main()
