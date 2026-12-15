import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './fixtures/adaptive-controller.js';
import {hash,h} from './fixtures/adaptive-result.js';
import {parseAdaptiveControllerScope,adaptiveControllerCost,adaptiveEpochBundle} from '../lib/adaptive-controller-scope.js';
const parse=(s:any)=>parseAdaptiveControllerScope(Buffer.from(JSON.stringify(s)),hash(s));
test('closed controller scope and conservative nonrefundable lifetime reservation',async()=>{
 const {scope,state}=await controllerFixture();assert.deepEqual(parse(scope),scope);
 (state.Campaign.Starts as any[]).push({ReservedMicroUsd:100,TaskStopped:true,Outcome:2});
 assert.equal(adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,2),230);
});
for(const [label,change]of Object.entries<(s:any)=>void>({extra:s=>s.callback='evil',latest:s=>s.functionVersion='$LATEST',newline:s=>s.functionVersion='1\n',
 foreignExecution:s=>s.executionArn+=':other',unbounded:s=>s.maximumTicks=129,missing:s=>delete s.initialSessionHash,
 envelope:s=>s.cost.maximumMicroUsd=200,freeTick:s=>s.cost.perTickMicroUsd=0,foreignRuntime:s=>s.runtime.taskRole+='other'}))
 test('scope rejects '+label,async()=>{const {scope}=await controllerFixture();change(scope);assert.throws(()=>parse(scope));});
test('cost binds initial session, start count, reserve and monotonic estimate',async()=>{
 const {scope,state}=await controllerFixture();assert.throws(()=>adaptiveControllerCost(scope,JSON.stringify(state),h('a'),0));
 state.LastEstimatedCostUsd=1;assert.throws(()=>adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,0));
 assert.equal(adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,0,false),110);
 state.LastEstimatedCostUsd=0;state.Campaign.PerStartReserveMicroUsd=1;assert.throws(()=>adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,0));
});
test('epoch derivation preserves context, candidate and fixed work amount',async()=>{
 const {scope,plan,f}=await controllerFixture(),original=JSON.parse(f.input.toString());plan.Parameters.EpochId='epoch2';plan.Parameters.ExperimentId='epoch2-work';plan.Parameters.DistinguishedBits=4;
 const output=adaptiveEpochBundle(scope,f.input,plan),next=JSON.parse(output.bytes.toString());
 assert.deepEqual(next.context,original.context);assert.deepEqual(next.policy,original.policy);
 assert.deepEqual(next.settings,{...original.settings,distinguished_bits:4});assert.equal(next.experiment_id,'epoch2-work');
 assert.equal(output.key,`adaptive/${scope.campaign}/epoch2/inputs/${output.sha256.slice(7)}.json`);
 plan.Parameters.ConfigurationHash=h('a');assert.throws(()=>adaptiveEpochBundle(scope,f.input,plan));
 assert.throws(()=>adaptiveEpochBundle(scope,Buffer.from('{}'),plan));
});
