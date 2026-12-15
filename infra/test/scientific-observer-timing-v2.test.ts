import {test} from 'node:test';import assert from 'node:assert/strict';
import {bindObserverTimingV2,readObserverTimingV2} from '../lib/scientific-observer-timing-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {createObserverResolverV2} from '../lib/scientific-observer-resolver-v2.js';
import {startScientificObserverV2} from '../lib/scientific-observer-start-v2.js';
import type {ObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
import {observerFundingFixture} from './scientific-observer-funding-fixture.js';
import {loadObserverGrantV2} from '../lib/scientific-observer-grant-v2.js';
const h='sha256:'+'a'.repeat(64),id='v2-timing',arn='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:run';
const body=JSON.stringify({schema_version:'2.0.0',experiment_id:id,configuration_hash:h,task_class:'generation',dependencies:[],task_token:'private-token'});
function fixture(){let row:any,calls=0;const snap:any={revision:1,digest:h,registration:{configurationHash:h,envelope:{stopGraceSeconds:30,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:540}]))}},state:{cancelled:false,deadline:2000,attempts:[]}};
 const client:any={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{calls++;if(c.input.TransactItems){if(row)throw Error('duplicate');row=c.input.TransactItems[2].Put.Item;assert.ok(!JSON.stringify(c.input).includes('private-token'));return {};}assert.equal(c.input.ConsistentRead,true);return {Item:row};}};
 const store:any={inspect:async()=>snap,inspectWorkflow:async()=>{}};return {client,store,snap,row:()=>row,calls:()=>calls};}
test('stage timing is immutable, callback-bound and does not extend on redelivery',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 const d=await bindObserverTimingV2(f.client,f.store,body,'generation',arn,100,signal,()=>100);assert.equal(d.parentDeadline,1000);
 await assert.rejects(bindObserverTimingV2(f.client,f.store,body,'generation',arn,110,signal,()=>110),/duplicate/);
 assert.equal((await readObserverTimingV2(f.client,f.store,body,'generation',arn,signal,()=>200)).parentDeadline,1000);
 await assert.rejects(readObserverTimingV2(f.client,f.store,body.replace('private-token','different'),'generation',arn,signal,()=>200),/binding/);
 await assert.rejects(readObserverTimingV2(f.client,f.store,body,'generation',arn,signal,()=>1000),/expired/);
});
test('stale entry, existing worker, corruption and cancellation reject',async()=>{
 const f=fixture(),s=new AbortController().signal;await assert.rejects(bindObserverTimingV2(f.client,f.store,body,'generation',arn,1,s,()=>100));assert.equal(f.calls(),0);
 f.snap.state.attempts=[{stage:'generation'}];await assert.rejects(bindObserverTimingV2(f.client,f.store,body,'generation',arn,100,s,()=>100));f.snap.state.attempts=[];
 await bindObserverTimingV2(f.client,f.store,body,'generation',arn,100,s,()=>100);f.snap.state.cancelled=true;await assert.rejects(readObserverTimingV2(f.client,f.store,body,'generation',arn,s,()=>200));
 f.snap.state.cancelled=false;f.row().digest='bad';await assert.rejects(readObserverTimingV2(f.client,f.store,body,'generation',arn,s,()=>200),/corrupt/);
});
test('resolver refuses caller-selected campaign and extended deadline before grant lookup',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 await bindObserverTimingV2(f.client,f.store,body,'generation',arn,100,signal,()=>100);
 const resolve=createObserverResolverV2(f.client,f.store,{account:'000000000000',campaignId:id,configurationHash:h,scopeHash:h,pin:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:h}},()=>200);
 const request={body,stage:'generation' as const,executionArn:arn,parentDeadline:1001,campaignDeadline:2000};
 await assert.rejects(resolve(request,signal),/choose deadline/);
 const count=f.calls();await assert.rejects(resolve({...request,body:body.replace(id,'v2-foreign')},signal),/scope/);assert.equal(f.calls(),count);
});
test('lost observer StartExecution response cannot start a second workflow on redelivery',async()=>{
 const f=fixture(),signal=new AbortController().signal;await bindObserverTimingV2(f.client,f.store,body,'generation',arn,100,signal,()=>100);
 let claimed=false,starts=0;const send=f.client.send;let fundingRows=new Map<string,any>();
 f.client.send=async(c:any)=>{if(c.input.TransactItems?.[2]?.Put?.Item.sk==='OBSERVER_START#generation'){
  if(claimed)throw Error('duplicate observer');claimed=true;assert.ok(!JSON.stringify(c.input).includes('private-token'));
  assert.equal(c.input.TransactItems[3].ConditionCheck.Key.sk,'STATE');
  assert.equal(c.input.TransactItems[0].ConditionCheck.Key.pk,'SCIENTIFIC_OBSERVER_GRANT#'+id);
  assert.equal(c.input.TransactItems[4].ConditionCheck.Key.pk,'SCIENTIFIC_VALIDATOR_GRANT#'+id);return {};}
  if(fundingRows.has(c.input.Key?.pk))return {Item:fundingRows.get(c.input.Key.pk)};return send(c);};
 const plan:ObserverBudgetV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:1',workflowVersionArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-observer:1',memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25};
 const sfn:any={config:f.client.config,send:async()=>{starts++;throw Error('lost response');}};
 fundingRows=await observerFundingFixture(f.snap,id,plan);
 const run=()=>startScientificObserverV2({ddb:f.client,sfn},f.store,{body,stage:'generation',executionArn:arn,parentDeadline:1000,campaignDeadline:2000},plan,200000,signal,()=>100);
 await assert.rejects(run(),/lost response/);await assert.rejects(run(),/duplicate observer/);assert.equal(starts,1);
});

test('observer funding reader accepts trusted concurrent progress but refuses authority drift',async()=>{
 const plan:ObserverBudgetV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:1',workflowVersionArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-observer:1',memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25};
 for(const kind of ['valid','progress','amount','remainder','link','missing','cancelled','unfunded','expired','registration','backwards']) {
  const f=fixture(),rows=await observerFundingFixture(f.snap,id,plan);
  const observer=rows.get('SCIENTIFIC_OBSERVER_GRANT#'+id),validator=rows.get('SCIENTIFIC_VALIDATOR_GRANT#'+id);
  if(kind==='amount')observer.reserved_micro_usd--;
  if(kind==='remainder')observer.remaining_services_micro_usd++;
  if(kind==='link')observer.validator_grant_hash='bad';
  if(kind==='missing')rows.delete('SCIENTIFIC_VALIDATOR_GRANT#'+id);
  if(kind==='cancelled')validator.cancelled=true;
  if(kind==='unfunded')observer.funded=false;
  let sends=0;f.client.send=async(c:any)=>{assert.equal(c.input.ConsistentRead,true);sends++;
   if(kind==='progress')f.snap.revision++;
   if(kind==='registration'&&sends===2)f.snap.registration.configurationHash='sha256:'+'b'.repeat(64);
   if(kind==='backwards'&&sends===2)f.snap.revision=0;
   return {Item:rows.get(c.input.Key.pk)};};
  // Immutable snapshots, as returned by the real store, permit drift detection.
  f.store.inspect=async()=>structuredClone(f.snap);
  const run=()=>loadObserverGrantV2(f.client,f.store,{campaignId:id,configurationHash:h,plan,availableMicroUsd:200000},new AbortController().signal,()=>kind==='expired'?2000:100);
  if(['valid','progress'].includes(kind))assert.equal((await run()).allocation.reservedMicroUsd,154434);
  else await assert.rejects(run(),kind);
 }
});
