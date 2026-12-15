import {test} from 'node:test';import assert from 'node:assert/strict';
import {executionCandidateFilesV2} from '../lib/scientific-execution-candidate-v2.js';
import {publishScientificResultV2} from '../lib/scientific-result-publisher-v2.js';
import {parseStageManifestV2} from '../lib/scientific-stage-inputs-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
const id='v2-candidate',hash='sha256:'+'a'.repeat(64);
function collected():any{return {members:[1,0].map(i=>({attempt:'execution-'+i,taskArn:'fixture-'+i,inputDigest:hash,claimDigest:hash,output:{result:Buffer.from(JSON.stringify({files:{'result.json':{base64:Buffer.from(JSON.stringify({verified:i===0,fixture:i})).toString('base64')}}})),lineage:{partition_index:i,partition_count:2,experiment_id:id,configuration_hash:hash,walk_configuration_hash:hash}}}))};}
test('candidate sorts partitions but preserves reservation receipts, never invents all-negative success',()=>{
 const c=collected(),files=executionCandidateFilesV2(id,hash,c),read=(p:string)=>JSON.parse(files.find(f=>f.path===p)!.bytes.toString());
 assert.equal(files.length,7);assert.deepEqual(read('execution-attempts.json').members.map((m:any)=>m.attempt),['execution-1','execution-0']);
 assert.deepEqual(read('result.json').solver_results.map((s:any)=>s.fixture),[0,1]);assert.equal(read('result.json').verified,true);
 c.members.forEach((m:any)=>m.output.result=Buffer.from(JSON.stringify({files:{'result.json':{base64:Buffer.from('{"verified":false}').toString('base64')}}})));
 assert.equal(JSON.parse(executionCandidateFilesV2(id,hash,c).find(f=>f.path==='result.json')!.bytes.toString()).verified,false);
 for(const mutate of [(v:any)=>v.members.pop(),(v:any)=>v.members[0].output.lineage.partition_index=0,(v:any)=>v.members[0].output.result=Buffer.from('{}')]){const bad=collected();mutate(bad);assert.throws(()=>executionCandidateFilesV2(id,hash,bad));}
});
test('candidate publisher composes manifest, exact readback and no callback/acceptance; partial put remains uncertain',async()=>{
 const refs=scientificStagesV2.slice(0,4).map(stage=>({stage,experiment_id:id,configuration_hash:hash,key:scientificWorkKeyV2(id,hash,stage)+'/manifest.json',sha256:hash,version_id:'v1'}));
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:id,configuration_hash:hash,dependencies:refs,task_token:'local-private'}),files=executionCandidateFilesV2(id,hash,collected());
 const objects=new Map<string,Buffer>();let writes=0;
 const ports={guard:async()=>{},read:async(k:string,v:string)=>{assert.equal(v,'v1');return objects.get(k)!;},putIfAbsent:async(k:string,b:Uint8Array)=>{assert(!objects.has(k));objects.set(k,Buffer.from(b));writes++;return 'v1';}};
 const ref=await publishScientificResultV2(body,'execution',hash,files,ports,new AbortController().signal);
 const manifest=parseStageManifestV2(objects.get(ref.key)!,ref,hash,refs);assert.equal(manifest.files.length,7);assert.equal(writes,8);assert(!JSON.stringify(manifest).includes('local-private'));
 let called=0;await assert.rejects(publishScientificResultV2(body,'execution',hash,files,{...ports,putIfAbsent:async()=>{called++;throw Error('uncertain');}},new AbortController().signal),/uncertain/);assert.equal(called,1);
});
