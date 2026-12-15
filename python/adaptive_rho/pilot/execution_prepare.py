"""Prepare immutable pilot solver shards from materialized accepted upstream data."""
from __future__ import annotations
import argparse,json
from pathlib import Path
from adaptive_rho.pilot.materialize import prepare
from adaptive_rho.pilot.ablations import prepare as prepare_ablations
from adaptive_rho.pilot.campaign import compile_campaign
from adaptive_rho.pilot.shards import build as build_shards
from adaptive_rho.spectral.pipeline import file_sha256

def build(workspace:Path, profile:dict, experiment_id:str)->dict:
    workspace=workspace.resolve(strict=True);artifacts=workspace/"artifacts";root=artifacts/"pilot-execution"
    if root.exists():raise ValueError("fresh pilot execution preparation required")
    primary=root/"primary";ablations=root/"ablations";graph=root/"graph";shards=root/"shards"
    prepare(profile,workspace,artifacts/"generation",artifacts/"training",{8:artifacts/"selection"},primary,labels=artifacts/"evaluation")
    prepare_ablations(workspace,primary,artifacts/"generation",ablations)
    primary_plan=json.loads((primary/"series-plan.json").read_text());ablation_plan=json.loads((ablations/"series-plan.json").read_text())
    compile_campaign(profile,primary_plan,ablation_plan,graph)
    manifest=build_shards(primary,ablations,graph,shards)
    return {"schema_version":"pilot-execution-preparation.1","experiment_id":experiment_id,
            "primary_units":len(primary_plan),"ablation_units":len(ablation_plan),
            "shards_manifest_sha256":file_sha256(shards/"manifest.json"),"manifest":manifest}

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--workspace",type=Path,required=True)
    parser.add_argument("--profile",type=Path,required=True);parser.add_argument("--experiment-id",required=True)
    args=parser.parse_args();print(json.dumps(build(args.workspace,json.loads(args.profile.read_text()),args.experiment_id),sort_keys=True))
if __name__=="__main__":main()
