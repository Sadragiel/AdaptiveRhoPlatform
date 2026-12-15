import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFinalizerGrantV2} from '../lib/scientific-finalizer-grant-v2.js';
import {allocateValidatorBudgetV2} from '../lib/scientific-validator-budget-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';

function fixture(){
 const h='sha256:'+'a'.repeat(64),fn='arn:aws:lambda:us-east-1:000000000000:function:finalizer:3';
 const host={campaignId:'v2-grant',configurationHash:h,scopeHash:h,pin:{functionArn:fn.replace('finalizer','validator'),codeHash:h}};
 const plan:any={...host.pin,scopeHash:h,memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,
  rateId:'synthetic',rateValidUntil:1000,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
  finalizer:{functionArn:fn,memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
   workerWindowSeconds:450,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}};
 const allocation=allocateValidatorBudgetV2(plan,50000,900);
 const grant:any={funded:true,cancelled:false,slots:6,configuration_hash:h,deadline:900,plan,allocation,
  grant_hash:contentHash(Buffer.from(JSON.stringify([host.campaignId,h,allocation.planHash])))};
 const snapshot:any={revision:1,digest:h,canonical:'snapshot',state:{cancelled:false,deadline:900},
  registration:{campaignId:host.campaignId,configurationHash:h,envelope:{overheadMicroUsd:50000,stopGraceSeconds:30,
   stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:360}]))}}};
 const client:any={config:{maxAttempts:async()=>1,region:async()=>'us-east-1'},send:async(c:any)=>{
  assert.equal(c.input.ConsistentRead,true);assert.deepEqual(c.input.Key,{pk:'SCIENTIFIC_VALIDATOR_GRANT#v2-grant',sk:'VALIDATOR_GRANT'});return {Item:grant};}};
 let reads=0;const store:any={inspect:async()=>{reads++;return structuredClone(snapshot);}};
 return {grant,snapshot,store,run:()=>loadFinalizerGrantV2(client,'table',store,host,fn,new AbortController().signal,()=>100)};
}
test('grant identity is recomputed from trusted pins and exact invoked version',async()=>{
 const f=fixture();const cfg=await f.run();assert.equal(cfg.grantHash,f.grant.grant_hash);assert.ok(cfg.functionArn.endsWith(':3'));
});
test('tampered, revoked, wrong-version and underfunded grant is refused',async()=>{
 for(const kind of ['hash','allocation','revoked','version','scope','budget','worker']){
  const f=fixture();
  if(kind==='hash')f.grant.grant_hash='sha256:'+'b'.repeat(64);
  if(kind==='allocation')f.grant.allocation.allocatedMicroUsd++;
  if(kind==='revoked')f.grant.cancelled=true;
  if(kind==='version')f.grant.plan.finalizer.functionArn=f.grant.plan.finalizer.functionArn.replace(':3',':4');
  if(kind==='scope')f.grant.plan.scopeHash='sha256:'+'b'.repeat(64);
  if(kind==='budget')f.snapshot.registration.envelope.overheadMicroUsd=1;
  if(kind==='worker')f.snapshot.registration.envelope.stages.training.taskDeadlineSeconds=600;
  await assert.rejects(f.run());
 }
});
test('trusted concurrent campaign progress does not invalidate immutable grant binding',async()=>{
 const f=fixture();let n=0;f.store.inspect=async()=>({...structuredClone(f.snapshot),revision:++n});
 assert.equal((await f.run()).grantHash,f.grant.grant_hash);
});
test('registration drift, cancellation and backwards revision still refuse runtime binding',async()=>{
 for(const kind of ['registration','cancelled','revision']){const f=fixture();let n=0;f.store.inspect=async()=>{
  const s=structuredClone(f.snapshot);if(++n===2){if(kind==='registration')s.registration.configurationHash='sha256:'+'b'.repeat(64);
   if(kind==='cancelled')s.state.cancelled=true;if(kind==='revision')s.revision=0;}return s;};
  await assert.rejects(f.run(),/snapshot changed/);
 }
});
