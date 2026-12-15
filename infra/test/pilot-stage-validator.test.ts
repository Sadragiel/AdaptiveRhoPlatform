import test from 'node:test';import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {validatePilotStageArtifacts} from '../lib/pilot-stage-validator.js';
const h='sha256:'+'a'.repeat(64);
function fixture(stage:'generation'|'evaluation'|'training'|'selection'){
  const inner:any={experiment_id:'pilot',complete:true};
  if(stage==='generation')Object.assign(inner,{generator_version:'pilot-contexts.1',candidate_rows:80});
  if(stage==='evaluation')Object.assign(inner,{evaluator_version:'step07.1',input_manifest_hash:h});
  if(stage==='training')Object.assign(inner,{trainer_version:'step08.1',artifacts:{}});
  if(stage==='selection')Object.assign(inner,{selector_version:'step09.1',candidate_manifest_hash:h,model_manifest_hash:h,model_sha256:h,entries:[{},{},{},{}]});
  const files=new Map<string,Uint8Array>([['manifest.json',Buffer.from(JSON.stringify(inner))]]);
  if(stage==='training')for(const [name,value] of [['accepted-model.onnx','model'],['dataset-metadata.json',JSON.stringify({candidate_manifest_hash:h,label_manifest_hash:h})]]){
    const bytes=Buffer.from(value);files.set(name,bytes);inner.artifacts[name]={sha256:contentHash(bytes)};
  }
  files.set('manifest.json',Buffer.from(JSON.stringify(inner)));
  const outputs=Object.fromEntries([...files].map(([name,bytes])=>[name,contentHash(bytes)]));
  const result=stage==='generation'?{candidate_rows:80}:stage==='evaluation'?{label_rows:80}:stage==='selection'?{contexts:4}:{};
  files.set('pilot-stage-receipt.json',Buffer.from(JSON.stringify({schema_version:'pilot-stage-receipt.1',stage:stage==='selection'?'selection-r8':stage,
    profile_hash:h,settings_sha256:h,inputs:{generation:{}},outputs,host_acceptance_required:true,result})));
  const manifest:any={stage,experiment_id:'pilot'};return {manifest,files};
}
for(const stage of ['generation','evaluation','training','selection'] as const)test('validates pilot '+stage,()=>{
  const f=fixture(stage);assert.equal(validatePilotStageArtifacts(f.manifest,f.files).stage,stage);
});
test('receipt cannot bless changed output or old smoke semantics',()=>{
  const f=fixture('training');f.files.set('accepted-model.onnx',Buffer.from('changed'));
  assert.throws(()=>validatePilotStageArtifacts(f.manifest,f.files),/inventory/);
  const g=fixture('generation'),receipt=JSON.parse(Buffer.from(g.files.get('pilot-stage-receipt.json')!).toString());receipt.stage='generation-smoke';
  g.files.set('pilot-stage-receipt.json',Buffer.from(JSON.stringify(receipt)));assert.throws(()=>validatePilotStageArtifacts(g.manifest,g.files));
});
test('exact step08.1 training contract may omit complete but never declare false',()=>{
  const accepted=fixture('training'),inner=JSON.parse(Buffer.from(accepted.files.get('manifest.json')!).toString());delete inner.complete;
  accepted.files.set('manifest.json',Buffer.from(JSON.stringify(inner)));
  const receipt=JSON.parse(Buffer.from(accepted.files.get('pilot-stage-receipt.json')!).toString());
  receipt.outputs['manifest.json']=contentHash(accepted.files.get('manifest.json')!);
  accepted.files.set('pilot-stage-receipt.json',Buffer.from(JSON.stringify(receipt)));
  assert.equal(validatePilotStageArtifacts(accepted.manifest,accepted.files).stage,'training');
  const refused=fixture('training'),bad=JSON.parse(Buffer.from(refused.files.get('manifest.json')!).toString());bad.complete=false;
  refused.files.set('manifest.json',Buffer.from(JSON.stringify(bad)));
  const refusedReceipt=JSON.parse(Buffer.from(refused.files.get('pilot-stage-receipt.json')!).toString());
  refusedReceipt.outputs['manifest.json']=contentHash(refused.files.get('manifest.json')!);
  refused.files.set('pilot-stage-receipt.json',Buffer.from(JSON.stringify(refusedReceipt)));
  assert.throws(()=>validatePilotStageArtifacts(refused.manifest,refused.files),/incomplete pilot training/);
});
