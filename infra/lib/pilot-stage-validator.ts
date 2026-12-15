/** Pure semantic validation for a proposed pilot stage snapshot. Transport has
 * already checked object hashes/versions and accepted ancestry. No AWS calls. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import type {StageManifestV2} from './scientific-stage-inputs-v2.js';

const hash=/^sha256:[a-f0-9]{64}$/;
function json(bytes:Uint8Array,name:string){assert(bytes.byteLength>0&&bytes.byteLength<=2*1024*1024,`${name} size`);try{return JSON.parse(Buffer.from(bytes).toString('utf8'));}catch{throw Error(`invalid ${name} JSON`);}}
export function validatePilotStageArtifacts(manifest:StageManifestV2,files:ReadonlyMap<string,Uint8Array>){
  assert(['generation','evaluation','training','selection'].includes(manifest.stage),'not a pilot upstream stage');
  const receiptBytes=files.get('pilot-stage-receipt.json');assert(receiptBytes,'pilot receipt absent');
  const receipt=json(receiptBytes,'pilot receipt'),localStage=manifest.stage==='selection'?'selection-r8':manifest.stage;
  assert.equal(receipt.schema_version,'pilot-stage-receipt.1');assert.equal(receipt.stage,localStage);
  assert.equal(receipt.host_acceptance_required,true);assert.match(receipt.profile_hash,hash);assert.match(receipt.settings_sha256,hash);
  assert(receipt.inputs&&typeof receipt.inputs==='object'&&!Array.isArray(receipt.inputs));
  assert(receipt.outputs&&typeof receipt.outputs==='object'&&!Array.isArray(receipt.outputs));
  const expected=Object.fromEntries([...files].filter(([path])=>path!=='pilot-stage-receipt.json').map(([path,bytes])=>[path,contentHash(bytes)]));
  assert.deepEqual(receipt.outputs,expected,'pilot receipt/output inventory mismatch');
  const inner=json(files.get('manifest.json')!,'inner manifest');
  assert.equal(inner.experiment_id,manifest.experiment_id);
  if(manifest.stage==='generation'){
    assert.equal(inner.complete,true);
    assert.equal(inner.generator_version,'pilot-contexts.1');assert(Number.isSafeInteger(inner.candidate_rows)&&inner.candidate_rows>=80&&inner.candidate_rows<=2560);
    assert.equal(receipt.result?.candidate_rows,inner.candidate_rows);
  }else if(manifest.stage==='evaluation'){
    assert.equal(inner.complete,true);
    assert.equal(inner.evaluator_version,'step07.1');assert.match(inner.input_manifest_hash,hash);
    assert(Number.isSafeInteger(receipt.result?.label_rows)&&receipt.result.label_rows>=1);
  }else if(manifest.stage==='training'){
    // The immutable step08.1 training contract predates the shared `complete`
    // flag. Its accepted pilot receipt and exact output inventory are the
    // completion proof. Accept an absent flag, or an explicit true from newer
    // compatible producers, but never reinterpret false as completed.
    assert(inner.complete===undefined||inner.complete===true,'incomplete pilot training manifest');
    assert.equal(inner.trainer_version,'step08.1');assert(inner.artifacts&&typeof inner.artifacts==='object');
    for(const name of ['accepted-model.onnx','dataset-metadata.json']){
      const bytes=files.get(name);assert(bytes,`missing ${name}`);assert.equal(inner.artifacts[name]?.sha256,contentHash(bytes));
    }
    const metadata=json(files.get('dataset-metadata.json')!,'dataset metadata');
    assert.match(metadata.candidate_manifest_hash,hash);assert.match(metadata.label_manifest_hash,hash);
  }else{
    assert.equal(inner.complete,true);
    assert.equal(inner.selector_version,'step09.1');assert.match(inner.candidate_manifest_hash,hash);assert.match(inner.model_manifest_hash,hash);
    assert.match(inner.model_sha256,hash);assert(Array.isArray(inner.entries)&&inner.entries.length>=4&&inner.entries.length<=16);
    assert.equal(receipt.result?.contexts,inner.entries.length);
  }
  return Object.freeze({schemaVersion:'pilot-stage-validation.1' as const,stage:manifest.stage,
    profileHash:receipt.profile_hash,settingsHash:receipt.settings_sha256,receiptHash:contentHash(receiptBytes),files:files.size});
}
