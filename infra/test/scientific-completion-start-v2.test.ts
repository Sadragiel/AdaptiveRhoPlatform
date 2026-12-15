import test from 'node:test';
import assert from 'node:assert/strict';
import {observeScientificCompletionV2} from '../lib/scientific-completion-observer-v2.js';
import {startFinalizerCompanionV2} from '../lib/scientific-companion-start-v2.js';
import {encodeFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {handoffScientificCompletionV2} from '../lib/scientific-completion-handoff-v2.js';
import {parseFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {checkScientificSmokeTimingV2} from '../lib/scientific-smoke-timing-v2.js';
const hash='sha256:'+'a'.repeat(64),id='v2-completion',prefix=scientificWorkKeyV2(id,hash,'generation');
const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:hash,dependencies:[],task_token:'test-capability'});
function fixture(){
 const snapshot:any={revision:1,digest:hash,canonical:'snapshot',registration:{campaignId:id,configurationHash:hash,envelope:{stages:{generation:{imageDigest:hash}}}},
 state:{deadline:1000,cancelled:false,attempts:[{id:'one',stage:'generation',taskArn:'task-one',stopped:true}]}};
 let reads=0;
 const store:any={inspect:async()=>{reads++;return structuredClone(snapshot);},inspectWorkflow:async()=>{}};
 const bytes=Buffer.from(JSON.stringify({schema_version:'2.0.0',stage:'generation',experiment_id:id,configuration_hash:hash,image_digest:hash,dependencies:[],
 files:[{path:'manifest.json',key:prefix+'/objects/'+hash.slice(7),version_id:'one',sha256:hash,bytes:2}]}));
 const ports={observe:async(taskArn:string)=>({taskArn,lastStatus:'STOPPED',exitCode:0}),manifest:async()=>({version:'v1',bytes})};
 return {snapshot,store,ports,reads:()=>reads};
}
test('trusted handoff withholds start until ready, fixes deadlines and refuses short parent window',async()=>{
 const f=fixture(),host={campaignId:id,configurationHash:hash,executionArn:'arn:aws:states:us-east-1:000000000000:execution:parent:run',parentDeadline:1000,campaignDeadline:1000};
 f.snapshot.registration.envelope={stopGraceSeconds:30,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:hash,taskDeadlineSeconds:540}]))};
 let starts=0;
 const ports={...f.ports,start:async(payload:Uint8Array)=>{starts++;const r=parseFinalizerRequestV2(payload);assert.equal(r.executionArn,host.executionArn);assert.equal(r.deadline,220);assert.equal(r.validatorDeadline,190);assert.equal(r.mode,'initial');return {executionArn:'companion',inputHash:hash};}};
 const run=(h=host)=>handoffScientificCompletionV2(h,body,'generation',f.store,ports,new AbortController().signal,()=>100);
 f.snapshot.state.attempts[0].stopped=false;assert.deepEqual(await run(),{status:'PENDING'});assert.equal(starts,0);
 f.snapshot.state.attempts[0].stopped=true;assert.equal((await run()).status,'STARTED');assert.equal(starts,1);
 await assert.rejects(run({...host,parentDeadline:339}),/window/);assert.equal(starts,1);
 await assert.rejects(run({...host,campaignId:'v2-other'}),/identity/);assert.equal(starts,1);
 f.snapshot.registration.envelope.stages.training.taskDeadlineSeconds=600;
 await assert.rejects(run(),/540/);assert.equal(starts,1);
});
test('technical timing accounts for all six stages and sequential allowances',()=>{
 const e:any={stopGraceSeconds:30,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:540}]))};
 assert.deepEqual(checkScientificSmokeTimingV2(e),{totalSeconds:900,remainingSeconds:0,handoffSeconds:240});
 e.stopGraceSeconds=31;assert.throws(()=>checkScientificSmokeTimingV2(e));e.stopGraceSeconds=30;
 for(const bad of [541,600,NaN,0]){e.stages.reduction.taskDeadlineSeconds=bad;assert.throws(()=>checkScientificSmokeTimingV2(e));}
 delete e.stages.reduction;assert.throws(()=>checkScientificSmokeTimingV2(e));
});
test('completion observation requires stopped success, accounting release and immutable manifest',async()=>{
 const f=fixture(),r=await observeScientificCompletionV2(f.store,body,'generation','parent',f.ports,new AbortController().signal,()=>100);
 assert.equal(r.status,'READY');assert.equal(f.reads(),2);
 f.snapshot.state.attempts[0].stopped=false;
 assert.deepEqual(await observeScientificCompletionV2(f.store,body,'generation','parent',f.ports,new AbortController().signal,()=>100),{status:'PENDING'});
 f.snapshot.state.attempts[0].stopped=true;
 await assert.rejects(observeScientificCompletionV2(f.store,body,'generation','parent',{...f.ports,observe:async taskArn=>({taskArn,lastStatus:'STOPPED',exitCode:1})},new AbortController().signal,()=>100));
 f.snapshot.state.cancelled=true;
 await assert.rejects(observeScientificCompletionV2(f.store,body,'generation','parent',f.ports,new AbortController().signal,()=>100));
});
test('manifest read race cannot become READY',async()=>{
 const f=fixture(),original=f.ports.manifest;
 f.ports.manifest=async()=>{f.snapshot.revision++;return original();};
 await assert.rejects(observeScientificCompletionV2(f.store,body,'generation','parent',f.ports,new AbortController().signal,()=>100),/snapshot changed/);
});
test('observed completion composes into single-use start; lost response and duplicates never resend',async()=>{
 const f=fixture(),r=await observeScientificCompletionV2(f.store,body,'generation','parent',f.ports,new AbortController().signal,()=>100);
 assert.equal(r.status,'READY');if(r.status!=='READY')return;
 const payload=encodeFinalizerRequestV2({schema_version:'2.0.0',stage:'generation',mode:'initial',body,proposed:r.artifact,
 executionArn:'arn:aws:states:us-east-1:000000000000:execution:parent:run',validatorDeadline:180,deadline:210});
 const scope={campaignId:id,configurationHash:hash,functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:2'};
 const config={maxAttempts:async()=>1,region:async()=>'us-east-1'};let claimed=false,starts=0;const order:string[]=[];
 const clients:any={ddb:{config,send:async(c:any)=>{if(claimed)throw Error('duplicate');claimed=true;order.push('reserve');
 assert.ok(!JSON.stringify(c.input).includes('test-capability'));}},sfn:{config,send:async()=>{starts++;order.push('start');throw Error('lost response');}}};
 const run=()=>startFinalizerCompanionV2(clients,scope,'arn:aws:states:us-east-1:000000000000:stateMachine:companion:1',payload,hash,new AbortController().signal,()=>100);
 await assert.rejects(run(),/lost response/);await assert.rejects(run(),/duplicate/);
 assert.deepEqual(order,['reserve','start']);assert.equal(starts,1);
});
