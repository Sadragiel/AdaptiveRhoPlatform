"""Actual local rehearsal of the seven-task pilot graph on a non-pilot fixture.

It uses real generators, labels, training, selection, two solver shards and
reduction, but performs no AWS calls and produces no scientific holdout claim.
"""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
import shutil
import subprocess

from adaptive_rho.analysis.profile import profile_hash, validate_profile
from adaptive_rho.pilot.cloud_reduction import build as reduce_cloud
from adaptive_rho.pilot.execution_prepare import build as prepare_execution
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot.stages import run as run_stage
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256


def _command(dll:Path,*args:str)->None:
    dotnet="/usr/share/dotnet/dotnet" if Path("/usr/share/dotnet/dotnet").is_file() else "dotnet"
    completed=subprocess.run([dotnet,str(dll),*map(str,args)],capture_output=True,text=True,timeout=240,check=False)
    if completed.returncode:
        raise RuntimeError(f"bounded pilot command failed ({completed.returncode}): {completed.stderr[-2000:]}")


def run(project:Path,protocol:Path,cost_path:Path,dll:Path,output:Path)->dict:
    project=project.resolve(strict=True);protocol=protocol.resolve(strict=True);cost_path=cost_path.resolve(strict=True);dll=dll.resolve(strict=True)
    output=output.resolve()
    if output.exists() or project/"artifacts" not in output.parents:
        raise ValueError("fresh rehearsal output below project artifacts required")
    profile=json.loads(protocol.read_text());profile=copy.deepcopy(profile)
    profile.update(data_role="pilot_holdout",root_seed=202609180146,pool_size_per_context_per_r=4,epochs=2)
    validate_profile(profile);identity=profile_hash(profile);experiment="v2-prepilot-fixture-20260918"
    output.mkdir(parents=True);workspace=output/"upstream";(workspace/"artifacts/pilot").mkdir(parents=True)
    settings=compile_settings(profile,"artifacts/pilot",experiment)
    profile_path=workspace/"artifacts/pilot/profile.json";profile_path.write_bytes(canonical_bytes(profile))
    for stage in ("generation","evaluation","training"):
        (workspace/f"artifacts/pilot/{stage}-settings.json").write_bytes(canonical_bytes(settings[stage]))
    (workspace/"artifacts/pilot/selection-r8-settings.json").write_bytes(canonical_bytes(settings["selections"]["8"]))
    generation=workspace/"artifacts/pilot/generation-settings.json"
    _command(dll,"generate-pilot-worker",generation,"--workspace",workspace,"--settings-sha256",file_sha256(generation))
    for stage in ("generation","evaluation","training","selection-r8"):
        run_stage(workspace,profile,identity,experiment,stage)
    aliases={"generation":"generation","labels":"evaluation","model":"training","selection-r8":"selection"}
    for source,target in aliases.items():shutil.copytree(workspace/f"artifacts/pilot/{source}",workspace/f"artifacts/{target}")
    prepare_execution(workspace,profile,experiment)
    workers=[]
    for shard in (0,1):
        root=output/f"worker-{shard}";shutil.copytree(workspace,root)
        plan=root/f"artifacts/pilot-execution/shards/shard-{shard}.json"
        _command(dll,"run-pilot-shard",plan,"--workspace",root,"--shard",str(shard));workers.append(root)
    reduction=output/"reduction";(reduction/"artifacts").mkdir(parents=True)
    for source,target in aliases.items():shutil.copytree(workspace/f"artifacts/pilot/{source}",reduction/f"artifacts/{target}")
    # Materialize the same accepted aggregate layout consumed by the cloud
    # reduction worker.  Worker-local directories are evidence sources; they
    # are not themselves the controller's `artifacts/execution` contract.
    execution=reduction/"artifacts/execution";execution.mkdir()
    shutil.copytree(workers[0]/"artifacts/pilot-execution/primary",execution/"prepared/primary")
    shutil.copytree(workers[0]/"artifacts/pilot-execution/ablations",execution/"prepared/ablations")
    results=execution/"results";results.mkdir()
    for shard,root in enumerate(workers):
        shutil.copy2(root/f"artifacts/pilot-execution/shards/pilot-shard-{shard}-results.json",
                     results/f"pilot-shard-{shard}-results.json")
    capsule={"schema_version":"pilot-cloud-capsule.1","experiment_id":experiment,"profile":profile,
             "profile_hash":identity,"compiled_settings":settings}
    cost=json.loads(cost_path.read_text());cost["source_envelope_sha256"]=file_sha256(project/"configs/pilot/cost-envelope-draft-v1.json")
    configuration={"schema_version":"pilot-reduction-dispatch.1","capsule":capsule,"cost_estimate":cost}
    manifest=reduce_cloud(reduction,configuration)
    report=json.loads((reduction/"artifacts/reduction/report.json").read_text())
    result={"schema_version":"prepilot-full-cloud-rehearsal.1","scientific_pilot":False,"aws_calls":0,
            "fixture_seed":profile["root_seed"],"profile_hash":identity,"task_graph":{"normal_starts":7,"shards":2},
            "units":manifest["manifest"]["primary_units"]+manifest["manifest"]["ablation_units"],
            "independently_solved":manifest["manifest"]["independently_solved"],
            "methods":sorted(report["analysis"]["summaries"]),"billing_verified":False,"status":"PASS"}
    (output/"evidence.json").write_bytes(canonical_bytes(result,indent=2));return result


def main()->None:
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--project",type=Path,required=True)
    parser.add_argument("--protocol",type=Path,required=True);parser.add_argument("--cost",type=Path,required=True)
    parser.add_argument("--dll",type=Path,required=True);parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args();print(json.dumps(run(args.project,args.protocol,args.cost,args.dll,args.output),sort_keys=True))


if __name__=="__main__":main()
