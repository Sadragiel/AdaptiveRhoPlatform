import test from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import type { ValidatorBudgetV2 } from '../lib/scientific-validator-budget-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';
import { allocateObserverBudgetV2, type ObserverBudgetV2 } from '../lib/scientific-observer-budget-v2.js';
const hash='sha256:'+'a'.repeat(64);
const plan:ValidatorBudgetV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:test:1',
 codeHash:hash,scopeHash:hash,memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,
 rateId:'test',rateValidUntil:1000,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
 finalizer:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
 workerWindowSeconds:600,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}};
function fixture() {
 const writes:any[]=[];
 const client:any={config:{maxAttempts:async()=>1},send:async(command:any)=>{writes.push(command.input);}};
 const store=new ScientificCampaignStoreV2(client,'test-table',()=>100);
 const snapshot:any={revision:3,digest:hash,canonical:'verified-test-snapshot',
   registration:{configurationHash:hash,envelope:{overheadMicroUsd:50000,stopGraceSeconds:30,
     stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:360}]))}},
   state:{cancelled:false,deadline:900,attempts:[]}};
 store.inspect=async()=>structuredClone(snapshot);
 return {store,writes,snapshot,client};
}
test('funding transaction fences snapshot and inserts one grant, without monthly update',async()=>{
 const f=fixture(); const grant=await f.store.fundValidatorGrant('v2-fund',hash,plan);
 const items=f.writes[0].TransactItems; assert.equal(items.length,2);
 assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':revision'],3);
 assert.equal(items[1].Put.ConditionExpression,'attribute_not_exists(pk)');
 assert.equal(items[1].Put.Item.grant_hash,grant); assert.equal(items[1].Put.Item.allocation.allocatedMicroUsd,39618);
 assert.equal(items.some((i:any)=>i.Update),false);
});

const observerPlan: ObserverBudgetV2 = {
 functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:1',
 workflowVersionArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-observer:1',
 memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC-NOT-AWS-QUOTE',
 rateValidUntil:1000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25,
};
function observerFixture() {
 const f=fixture(); f.snapshot.registration.envelope.overheadMicroUsd=250000;
 return {...f, validator:{...structuredClone(plan),otherOverheadMicroUsd:200000},
   observer:{plan:structuredClone(observerPlan),remainingServicesMicroUsd:40000}};
}
test('observer and validator funding are one insert-only transaction inside existing overhead',async()=>{
 const f=observerFixture(),hash=await f.store.fundValidatorGrant('v2-fund',plan.codeHash,f.validator,f.observer);
 assert.equal(f.writes.length,1); const items=f.writes[0].TransactItems;
 assert.equal(items.length,3); const validator=items[1].Put.Item,observer=items[2].Put.Item;
 assert.equal(observer.validator_grant_hash,hash);
 assert.equal(observer.pk,'SCIENTIFIC_OBSERVER_GRANT#v2-fund');
 assert.equal(observer.plan_hash,allocateObserverBudgetV2(observerPlan,160000,900).planHash);
 assert.equal(observer.reserved_micro_usd,154434);
 assert.equal(observer.available_micro_usd,160000);assert.equal(observer.remaining_services_micro_usd,40000);
 assert.ok(validator.allocation.allocatedMicroUsd+observer.reserved_micro_usd+40000<=250000);
 assert.equal(items[2].Put.ConditionExpression,'attribute_not_exists(pk)');
 assert.equal(items.some((i:any)=>i.Update||JSON.stringify(i).includes('MONTH#')),false);
});
test('observer rejects unfunded, cross-account, expired-rate and incompatible-timing plans before writes',async()=>{
 for(const kind of ['zero','overspend','account','expired','timing','cancelled','started']) {
  const f=observerFixture();
  if(kind==='zero')f.observer.remainingServicesMicroUsd=0;
  if(kind==='overspend')f.observer.remainingServicesMicroUsd=50000;
  if(kind==='account')f.observer.plan.functionArn=f.observer.plan.functionArn.replace('000000000000','111111111111');
  if(kind==='expired')f.observer.plan.rateValidUntil=899;
  if(kind==='timing')f.snapshot.registration.envelope.stages.training.taskDeadlineSeconds=541;
  if(kind==='cancelled')f.snapshot.state.cancelled=true;
  if(kind==='started')f.snapshot.state.attempts.push({});
  await assert.rejects(f.store.fundValidatorGrant('v2-fund',hash,f.validator,f.observer));
  assert.equal(f.writes.length,0,kind);
 }
});
test('failed joint transaction is not retried or replaced with a partial funded insert',async()=>{
 for(const error of ['TransactionCanceledException','AccessDeniedException','reply lost']) {
  const f=observerFixture();let calls=0;
  f.client.send=async()=>{calls++;throw Error(error);};
  await assert.rejects(f.store.fundValidatorGrant('v2-fund',hash,f.validator,f.observer),new RegExp(error));
  assert.equal(calls,1);
 }
});
test('started, cancelled, mismatched and underfunded campaigns never write',async()=>{
 for(const kind of ['started','cancelled','mismatch','budget','worker-time']){
  const f=fixture();
  if(kind==='started')f.snapshot.state.attempts.push({});
  if(kind==='cancelled')f.snapshot.state.cancelled=true;
  if(kind==='budget')f.snapshot.registration.envelope.overheadMicroUsd=100;
  if(kind==='worker-time')f.snapshot.registration.envelope.stages.training.taskDeadlineSeconds=600;
  await assert.rejects(f.store.fundValidatorGrant('v2-fund',kind==='mismatch'?'sha256:'+'b'.repeat(64):hash,plan));
  assert.equal(f.writes.length,0);
 }
});
