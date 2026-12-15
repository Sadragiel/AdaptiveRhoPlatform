"""Stage the S6/S7 frozen launch identity contract and verify all reviewed inputs."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import subprocess


HERE = Path(__file__).resolve().parent


def checked_replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Source projection marker changed")
    return text.replace(old,new)


def canonical(payload):
    return (json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()


def main(repo, stage, approved):
    rows = approved["runs"]
    frozen = {identity:row for identity,row in rows.items() if row["kind"] in ("S6","S7")}
    if len(frozen) != 1200:
        raise ValueError("The fixed study grid requires 1,200 exact inputs")
    kinds = {"workers-1":(1,None),"workers-2":(2,None),"static-2":(2,"static-2"),
             "scheduled-1-2-1":(2,"scheduled-1-2-1")}
    bindings = {}
    cases = []
    for identity,row in frozen.items():
        value = row["input"]
        raw = canonical(value)
        digest = "sha256:"+sha256(raw).hexdigest()
        bits = int(value["context"]["subgroup_order"]).bit_length()
        workers, mode = kinds[value["treatment"]]
        if digest != row["configuration_sha256"] or bits not in range(36,41) or row["workers"]!=workers:
            raise ValueError(f"Frozen runtime input differs: {identity}")
        bindings[identity] = {"bits":bits,"workers":workers,"configurationHash":digest,
                              **({"mode":mode} if mode else {})}
        cases.append({"identity":identity,"payload":raw.decode(),"binding":bindings[identity]})
    source = repo/"infra/lib"
    destination = stage/"lib"
    destination.mkdir(parents=True,exist_ok=True)
    (destination/"chapter4-main-fixed-bindings.ts").write_bytes(("export const mainFixedBindings = "+
        json.dumps(bindings,sort_keys=True,separators=(",",":"))+" as const;\n").encode())
    parent = (source/"chapter4-fixed-study.ts").read_text(encoding="utf-8")
    parent = checked_replace(parent,"import { contentHash, type WorkIdentity } from './cloud-worker-contract.js';",
        "import { contentHash, type WorkIdentity } from './cloud-worker-contract.js';\n"+
        "import { mainFixedBindings } from './chapter4-main-fixed-bindings.js';")
    parent = checked_replace(parent,"type Study = { bits: number; workers: 1 | 2; mode?: FixedStudyMode };",
        "type Study = { bits: number; workers: 1 | 2; mode?: FixedStudyMode; configurationHash?: string };")
    parent = checked_replace(parent,"  const phased = phasedExperiment.exec(id);",
        """  const mainId = id.endsWith('-x1') ? id.slice(0, -3) : id;
  if (Object.hasOwn(mainFixedBindings, mainId)) return (mainFixedBindings as Record<string, Study>)[mainId];
  const phased = phasedExperiment.exec(id);""")
    parent = checked_replace(parent,"    throw Error('Fixed study input identity mismatch');",
        """    throw Error('Fixed study input identity mismatch');
  if (expected.configurationHash && expected.configurationHash !== work.configurationHash)
    throw Error('Input differs from the frozen fixed study cell');""")
    (destination/"chapter4-fixed-study.ts").write_bytes(parent.encode())
    (destination/"cloud-worker-contract.ts").write_bytes((source/"cloud-worker-contract.ts").read_bytes())

    caller=(source/"medium-calibration-admission.ts").read_text(encoding="utf-8")
    caller=checked_replace(caller,"  const account = admission.clusterArn.split(':')[4];",
        """  const account = admission.clusterArn.split(':')[4];
  const monthMatches = study?.configurationHash
    ? ['2026-12','2027-01'].includes(admission.month) && study.configurationHash === admission.work.configurationHash
    : executionMonth(admission.work.experimentId) === admission.month.replace('-', '');""")
    caller=checked_replace(caller,"    || executionMonth(admission.work.experimentId) !== admission.month.replace('-', '')",
        "    || !monthMatches")
    (destination/"medium-calibration-admission.ts").write_bytes(caller.encode())
    (destination/"execution-envelope.ts").write_bytes((source/"execution-envelope.ts").read_bytes())

    worker=(source/"cloud-worker-main.ts").read_text(encoding="utf-8")
    worker=checked_replace(worker,"  if (/^v2-medium-(?:b|s7q)-/.test(id) && (!fixed",
        "  if ((/^v2-medium-(?:b|s7q)-/.test(id) || /^v2-ch4r-202612-s[67]-/.test(id)) && (!fixed")
    (destination/"cloud-worker-main.ts").write_bytes(worker.encode())
    js = """
const assert=require('node:assert/strict');
const read=require('node:fs').readFileSync;
const {parseFixedStudyInput,fixedStudyIdentity}=require('./lib/chapter4-fixed-study.ts');
const {mediumCalibrationBinding}=require('./lib/medium-calibration-admission.ts');
const {contentHash}=require('./lib/cloud-worker-contract.ts');
const cases=JSON.parse(read(0,'utf8'));
const task='arn:aws:ecs:us-east-1:123456789012:task-definition/adaptive-rho-dev-worker:13';
for(const c of cases) {
  const bytes=Buffer.from(c.payload);
  const plan=fixedStudyIdentity(c.identity);
  assert.deepEqual(plan,c.binding);
  const work={experimentId:c.identity,taskClass:'execution',configurationHash:contentHash(bytes)};
  const expected=plan.mode==='scheduled-1-2-1'?300:180;
  const envelope={maxTaskStarts:plan.workers,maxConcurrentTasks:plan.workers,maximumMicroUsd:100000,taskDeadlineSeconds:expected};
  for(const month of ['2026-12','2027-01']) {
    const admission={work,envelope,month,clusterArn:'arn:aws:ecs:us-east-1:123456789012:cluster/adaptive-rho-dev-execution'};
    assert.equal(mediumCalibrationBinding(admission,task,expected+80).taskDefinitionArn,task);
  }
  for(const id of [c.identity,c.identity+'-x1']) {
    const output=parseFixedStudyInput(bytes,{...work,experimentId:id});
    assert.equal(output.workers,plan.workers);
    assert.equal(output.mode,plan.mode);
  }
}
const sample=cases[0], other=cases[1];
assert.throws(()=>parseFixedStudyInput(Buffer.from(other.payload),{experimentId:sample.identity,
  taskClass:'execution',configurationHash:contentHash(Buffer.from(other.payload))}),/frozen fixed study cell/);
assert.equal(fixedStudyIdentity(sample.identity+'-x2'),undefined);
assert.equal(fixedStudyIdentity(sample.identity+'\\n'),undefined);
assert.equal(fixedStudyIdentity('v2-ch4r-202612-s8-c99-r99-t9'),undefined);
assert.deepEqual(fixedStudyIdentity('v2-medium-b-20261208000001-bits36-workers-1'),{bits:36,workers:1});
console.log(JSON.stringify({preregistered_rows:cases.length,validated_original_and_recovery_identities:cases.length*2,
  supported_month_bindings:cases.length*2,negative_and_legacy_checks:5}));
"""
    entry=stage/"check-fixed-route.cjs"
    entry.write_text(js,encoding="utf-8")
    bundle=stage/"check-fixed-route-bundle.cjs"
    subprocess.run(["node",str(repo/"infra/node_modules/esbuild/bin/esbuild"),str(entry),"--bundle",
                    "--platform=node",f"--outfile={bundle}"],check=True,capture_output=True)
    result=subprocess.run(["node",str(bundle)],input=json.dumps(cases),text=True,capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr)
    print(result.stdout.strip())


if __name__ == "__main__":
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("repo",type=Path)
    parser.add_argument("stage",type=Path)
    parser.add_argument("scope",type=Path)
    args=parser.parse_args()
    main(args.repo.resolve(),args.stage.resolve(),json.loads(args.scope.read_bytes()))
