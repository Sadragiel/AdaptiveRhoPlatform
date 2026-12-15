"""Test the exact S8 input, lane, time and shard contracts before runtime wiring."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import subprocess


def encode(value):
    return (json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()


def main(repo, stage, scopefile):
    scopebytes = scopefile.read_bytes()
    assert sha256(scopebytes).hexdigest()=="1fa3c0f3a427f1ab0a4884c66d5930f005704caa544df8e75394c4f680d34bad"
    scope = json.loads(scopebytes)
    manifest = {}
    cases = []
    for id,row in scope["runs"].items():
        if row["kind"] not in ("S8","S8Q"):
            continue
        payload=row["input"]|{"documents":scope["condition_documents"][str(row["input"]["condition"])]}
        raw=encode(payload)
        digest="sha256:"+sha256(raw).hexdigest()
        assert digest==row["configuration_sha256"]
        manifest[id]={"configuration":digest,"treatment":payload["worker_treatment"],
                      "deadline":payload["deadline_seconds"],"control":row.get("stop_control",False)}
        cases.append([id,raw.decode(),manifest[id]])
    assert len(cases)==1809
    lib=stage/"lib"
    (lib/"cloud-worker-contract.ts").write_bytes((repo/"infra/lib/cloud-worker-contract.ts").read_bytes())
    (lib/"chapter4-package-bindings.ts").write_bytes(b"export const packageBindings = "+encode(manifest).strip()+b" as const;\n")
    script = """
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {parseChapter4Package,assignedPackageContexts,chapter4PackageWindow,readChapter4PackageShard}=require('./lib/chapter4-package-contract.ts');
const {assembleChapter4PackageResult}=require('./lib/chapter4-package-result.ts');
const {contentHash}=require('./lib/cloud-worker-contract.ts');
const cases=JSON.parse(readFileSync(0,'utf8'));
let observations=0;
const samples={};
for(const [id,json,manifest] of cases) {
  const work={experimentId:id,taskClass:'execution',configurationHash:manifest.configuration};
  const input=Buffer.from(json);
  const study=parseChapter4Package(input,work);
  const observed=[];
  const phases=[];
  const prefix='jobs/execution/'+id+'/'+manifest.configuration.slice(7)+'/objects/';
  const stopCode=study.stopControl?'UserInitiated':'EssentialContainerExited';
  const slots=[0,1].map(lane=>({lane,arn:'arn:aws:ecs:us-east-1:123456789012:task/adaptive-rho-dev-execution/'+(lane+1).toString().repeat(32),
     status:'STOPPED',stopCode,startedMs:200,stoppedMs:study.scheduled&&lane===1?2500:604000,stopIntent:study.stopControl}));
  for(const phase of [0,1,2]) {
    const lanes=study.scheduled&&phase!==1?[0]:[0,1];
    const shards=[];
    for(const lane of lanes) {
      const docs=assignedPackageContexts(study,phase,lane);
      observations+=docs.length;
      observed.push(...docs.map(d=>d.context_id));
      const shard={schema_version:'chapter4-cloud-package-shard.1',experiment_id:id,configuration_hash:work.configurationHash,
        model_sha256:study.model_sha256,phase,lane,tasks:docs.map(d=>({context_id:d.context_id,status:'timeout',answer:null,
          selection_ns:0,search_ns:0,transitions:0,dp_hits:0,policy_sha256:null}))};
      assert.deepEqual(readChapter4PackageShard(Buffer.from(JSON.stringify(shard)),study,work,phase,lane).tasks,shard.tasks);
      samples.valid={shard,study,work,phase,lane};
      const bytes=Buffer.from(JSON.stringify(shard)), digest=contentHash(bytes);
      shards.push({lane,bytes,leaseTaskArn:slots[lane].arn,ref:{key:prefix+digest.slice(7),versionId:'qualified-unit-'+phase+lane,
        bytes:bytes.length,sha256:digest}});
    }
    phases.push({index:phase,openedMs:1000+phase*1000,acceptedMs:1100+phase*1000,shards});
  }
  assert.deepEqual(observed.sort(),study.documents.map(d=>d.context_id).sort());
  const source={key:prefix+work.configurationHash.slice(7),versionId:'approved-input',bytes:input.length,sha256:work.configurationHash};
  const terminal={imageDigest:'sha256:'+'3'.repeat(64),starts:2,active:0,applicationStartsMs:1000,applicationEndsMs:601000,
     workflowEndsMs:610000,slots,phases};
  const report=assembleChapter4PackageResult(work,input,source,terminal);
  assert.equal(report.task_slots,64);
  assert.equal(report.resource_released,true);
  samples.closure={work,input,source,terminal};
}
const {shard,study,work,phase,lane}=samples.valid;
function verify(input){ return readChapter4PackageShard(Buffer.from(JSON.stringify(input)),study,work,phase,lane); }
assert.throws(()=>verify({...shard,lane:lane===0?1:0}),/inventory/);
assert.throws(()=>verify({...shard,tasks:shard.tasks.slice(1)}),/inventory/);
assert.throws(()=>verify({...shard,tasks:[{...shard.tasks[0],answer:123},...shard.tasks.slice(1)]}),/status/);
assert.throws(()=>verify({...shard,tasks:[{...shard.tasks[0],context_id:'foreign'},...shard.tasks.slice(1)]}),/roster/);
assert.deepEqual(chapter4PackageWindow(1_000_000,1_092_286,1_900_000),
  {applicationStartsMs:1_092_286,applicationEndsMs:1_692_286,lifecycleEndsMs:1_900_000});
assert.throws(()=>chapter4PackageWindow(1_000_000,1_180_001,1_900_000),/readiness/);
assert.throws(()=>chapter4PackageWindow(1_000_000,1_170_000,1_800_000),/readiness/);
const t=samples.closure;
assert.throws(()=>assembleChapter4PackageResult(t.work,t.input,t.source,{...t.terminal,active:1}),/scope/);
assert.throws(()=>assembleChapter4PackageResult(t.work,t.input,{...t.source,versionId:'null'},t.terminal),/scope/);
const corrupt=structuredClone(t.terminal);
corrupt.phases[0].shards[0].bytes[0]^=1;
assert.throws(()=>assembleChapter4PackageResult(t.work,t.input,t.source,corrupt),/pinned/i);
console.log(JSON.stringify({frozen_packages:cases.length,task_slots_checked:observations,
  six_configuration_lane_rosters:'PASS',startup_and_shutdown_window:'PASS',exact_64_task_closure:'PASS',negative_cases:9}));
"""
    entry=stage/"check-package-route.cjs"
    entry.write_text(script,encoding="utf-8")
    bundle=stage/"check-package-route-bundle.cjs"
    subprocess.run(["node",str(repo/"infra/node_modules/esbuild/bin/esbuild"),str(entry),"--bundle",
                    "--platform=node",f"--outfile={bundle}"],check=True,capture_output=True)
    result=subprocess.run(["node",str(bundle)],input=json.dumps(cases),text=True,capture_output=True,check=True)
    print(result.stdout.strip())


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("repo",type=Path)
    parser.add_argument("stage",type=Path)
    parser.add_argument("scope",type=Path)
    options=parser.parse_args()
    main(options.repo.resolve(),options.stage.resolve(),options.scope)
