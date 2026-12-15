import {test} from 'node:test';import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {parseLaunchPlanV2,launchAttemptIdentityV2} from '../lib/scientific-launch-plan-v2.js';
import {priceLaunchAdmissionV2,fundLaunchAdmissionV2,readLaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {makeScientificControllerHostV2} from '../lib/scientific-controller-host-v2.js';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
import {observerFundingFixture} from './scientific-observer-funding-fixture.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
test('immutable plan fixes six stages/seven slots, identity is stable, size/foreign/expanded plans fail',()=>{
 const f=launchFixtureV2(),p=parseLaunchPlanV2(f.bytes);assert.deepEqual(p,f.plan);
 assert.deepEqual(launchAttemptIdentityV2(p,'execution',0),launchAttemptIdentityV2(p,'execution',0));
 assert.notEqual(launchAttemptIdentityV2(p,'execution',0).launchToken,launchAttemptIdentityV2(p,'execution',1).launchToken);
 assert.throws(()=>launchAttemptIdentityV2(p,'generation',1));
 for(const mutate of [(v:any)=>v.stages.execution.settings.push(v.stages.execution.settings[0]),(v:any)=>v.stages.training.workerSeconds=421,(v:any)=>v.stages.generation.taskDefinition=v.stages.training.taskDefinition,(v:any)=>v.network.extra=true]){const q=structuredClone(f.plan);mutate(q);assert.throws(()=>parseLaunchPlanV2(Buffer.from(JSON.stringify(q))));}
});
test('launch price is bounded and version/rate/extra-field drift fails',()=>{
 const {grant}=launchFixtureV2(),p=priceLaunchAdmissionV2(grant);assert.equal(p.calls,55);assert.equal(p.transitions,300);assert.equal(p.reservedMicroUsd,139555);
 assert.throws(()=>priceLaunchAdmissionV2({...grant,rateExpiry:1999}));assert.throws(()=>priceLaunchAdmissionV2({...grant,controllerArn:grant.controllerArn.replace(':1',':$LATEST')}));
 assert.throws(()=>priceLaunchAdmissionV2({...grant,extra:true} as any));
});
test('workflow uses qualified sync controller; no retry, bounded collection and guards reject redrive',async()=>{
 const {grant}=launchFixtureV2(),d=scientificLaunchWorkflowV2(grant.controllerArn);
 assert.equal(d.TimeoutSeconds,630);assert.equal(d.States.Wait.Seconds,10);
 const calls=[d.States.LaunchFirst,d.States.LaunchSecond,d.States.Collect];
 for(const s of calls){assert.equal((s as any).Retry,undefined);assert.equal(s.Arguments.InvocationType,'RequestResponse');
  const q=jsonata(s.Arguments.FunctionName.slice(2,-2));await assert.rejects(q.evaluate({}, {states:{context:{Execution:{RedriveCount:1},State:{RetryCount:0}},input:{request:{parentDeadline:9999999999}}}}));}
 assert.match(d.States.CheckCollection.Choices[0].Condition,/poll < 48/);
});
test('controller host rejects foreign/version input before clients; closes and sanitizes errors',async()=>{
 const f=launchFixtureV2();let made=0,closed=0;
 const create=()=>{made++;return {clients:{} as any,close(){closed++;}};};
 const run=async()=>{throw Error('private-fixture');};const host=makeScientificControllerHostV2(f.grant,create,run,()=>100);
 const context:any={invokedFunctionArn:f.grant.controllerArn,functionVersion:'1',getRemainingTimeInMillis:()=>30000};
 const event={request:f.request,operation:'launch',index:0,launchExecutionArn:'fixture'};
 await assert.rejects(host(event,{...context,functionVersion:'2'}));assert.equal(made,0);
 await assert.rejects(host(event,context),e=>!String(e).includes('private-fixture'));assert.equal(made,1);assert.equal(closed,1);
});
test('funding fits only existing reserve, is insert-only, cannot runtime-authorize cancelled grant',async()=>{
 const f=launchFixtureV2(),a=priceLaunchAdmissionV2(f.grant);let saved:any,remaining=100000,cancelled=false;
 const snapshot:any={revision:0,digest:f.grant.configurationHash,canonical:'snapshot',registration:{configurationHash:f.grant.configurationHash,envelope:{stopGraceSeconds:30,stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{taskDeadlineSeconds:420}]))}},state:{cancelled:false,attempts:[],deadline:2000}};
 const observerPlan:any={functionArn:f.grant.controllerArn.replace('controller','observer'),workflowVersionArn:f.grant.workflowArn.replace('launch','observer'),memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25};
 let rows=await observerFundingFixture(snapshot,f.grant.campaignId,observerPlan,200000,remaining);
 const observer=()=>({...rows.get(`SCIENTIFIC_OBSERVER_GRANT#${f.grant.campaignId}`),cancelled});
 const ddb:any={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{
  if(c.constructor.name==='GetCommand')return {Item:c.input.Key.sk==='LAUNCH_GRANT'?saved:c.input.Key.sk==='OBSERVER_GRANT'?observer():rows.get(c.input.Key.pk)};
  assert.equal(c.constructor.name,'TransactWriteCommand');if(saved)throw Error('conditional');saved=c.input.TransactItems.find((i:any)=>i.Put).Put.Item;return {};
 }};
 const store:any={inspect:async()=>structuredClone(snapshot)};
 const signal=new AbortController().signal;
 await assert.rejects(fundLaunchAdmissionV2(ddb,store,f.grant,signal,()=>100),/fit/);assert.equal(saved,undefined);
 remaining=200000;rows=await observerFundingFixture(snapshot,f.grant.campaignId,observerPlan,200000,remaining);await fundLaunchAdmissionV2(ddb,store,f.grant,signal,()=>100);assert.equal((saved as any).reserved_micro_usd,a.reservedMicroUsd);
 await assert.rejects(fundLaunchAdmissionV2(ddb,store,f.grant,signal,()=>100),/conditional/);
 await readLaunchAdmissionV2(ddb,store,f.grant,signal,()=>100);cancelled=true;
 await assert.rejects(readLaunchAdmissionV2(ddb,store,f.grant,signal,()=>100),/parent changed/);
});
