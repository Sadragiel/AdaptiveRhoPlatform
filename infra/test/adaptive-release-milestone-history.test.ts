import test from 'node:test';import assert from 'node:assert/strict';
import {createAdaptiveReleaseMilestoneHistory,selectAdaptiveReleaseMilestoneHistory} from '../scripts/support/adaptive-release-milestone-history.js';
import {adaptiveReleaseDependencies,releaseHash,type ReleasePhase} from '../lib/adaptive-release-transaction.js';

const h=(value:string)=>releaseHash(value),phase='controller-binding' as const,
 plan:any={schemaVersion:'14B.adaptive-release-transaction.1',phase,stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',approvalId:'LOCAL-HISTORY',inputHash:h('input'),
  templateHash:h('template'),baselineHash:h('baseline'),otherStackHash:h('other'),reviewedEffectsHash:h('effects'),issuedAt:10,expiresAt:20,dependencyReceipts:{'disabled-hosts':h('disabled')}},
 completion:any={at:15,templateHash:plan.templateHash,otherStackHash:plan.otherStackHash,planHash:releaseHash(plan),qualifiedReadbackHash:h('qualified'),
  retainedResourceReadbackHash:h('retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'},
 historical:any={schemaVersion:'14B.historical-release-dependency.1',phase,plan,completion},
 compact=()=>({schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:completion.templateHash,
  readbackHash:releaseHash({qualifiedReadbackHash:completion.qualifiedReadbackHash,retainedResourceReadbackHash:completion.retainedResourceReadbackHash}),approvalEvidenceHash:completion.planHash});
class J{constructor(readonly values:Record<string,unknown>){}get(key:string){return this.values[key]}putExclusive(){throw Error('read only')}}
const anchor=(name:'launch-binding'|'execution-cutover',adopted:any=compact(),adoptedPhase:ReleasePhase=phase)=>{const anchorPlan:any={...plan,phase:name,inputHash:h(name+'-input'),templateHash:h(name+'-template'),dependencyReceipts:Object.fromEntries(adaptiveReleaseDependencies[name].map(dependency=>[dependency,dependency===adoptedPhase?releaseHash(adopted):h(name+'-'+dependency)]))},
 anchorCompletion:any={...completion,templateHash:anchorPlan.templateHash,planHash:releaseHash(anchorPlan),qualifiedReadbackHash:h(name+'-qualified'),retainedResourceReadbackHash:h(name+'-retained')},
 anchorCompact={schemaVersion:'14B.external-release-dependency.1',phase:name,installedTemplateHash:anchorCompletion.templateHash,readbackHash:releaseHash({qualifiedReadbackHash:anchorCompletion.qualifiedReadbackHash,retainedResourceReadbackHash:anchorCompletion.retainedResourceReadbackHash}),approvalEvidenceHash:anchorCompletion.planHash},
 dependency:any={schemaVersion:'14B.historical-release-dependency.1',phase:name,plan:anchorPlan,completion:anchorCompletion,adoptedDependencies:{[adoptedPhase]:adopted}};
 return {dependency,compact:anchorCompact};};

test('selects an exact current pair without historical substitution',()=>{const selected=selectAdaptiveReleaseMilestoneHistory(phase,new J({[phase+'/plan']:plan,[phase+'/complete']:completion}) as any,{});
 assert.equal(selected.location,'current');assert.deepEqual(selected.plan,plan);assert.deepEqual(selected.completion,completion);});
test('selects historical pair only through the exact compact durable receipt',()=>{const selected=selectAdaptiveReleaseMilestoneHistory(phase,new J({[phase+'/complete']:compact()}) as any,{[phase]:historical});
 assert.equal(selected.location,'historical');assert.deepEqual(selected.plan,plan);assert.deepEqual(selected.completion,completion);});
test('selects a historical pair through one exact journal-linked adopted receipt',()=>{const linked=anchor('launch-binding'),selected=selectAdaptiveReleaseMilestoneHistory(phase,new J({'launch-binding/complete':linked.compact}) as any,{[phase]:historical,'launch-binding':linked.dependency});
 assert.equal(selected.location,'historical');assert.deepEqual(selected.plan,plan);assert.deepEqual(selected.completion,completion);});
for(const [name,values,history,pattern] of [
 ['mixed current/historical',{[phase+'/plan']:plan,[phase+'/complete']:completion},{[phase]:historical},/mixed current and historical/],
 ['missing current completion',{[phase+'/plan']:plan},{},/current milestone completion missing/],
 ['missing historical plan',{[phase+'/complete']:compact()},{},/historical milestone plan missing/],
 ['missing compact receipt',{}, {[phase]:historical},/historical compact milestone receipt missing/],
 ['changed compact template',{[phase+'/complete']:{...compact(),installedTemplateHash:h('wrong')}},{[phase]:historical},/compact link changed/],
 ['changed compact readback',{[phase+'/complete']:{...compact(),readbackHash:h('wrong')}},{[phase]:historical},/compact link changed/],
 ['changed compact approval',{[phase+'/complete']:{...compact(),approvalEvidenceHash:h('wrong')}},{[phase]:historical},/compact link changed/],
 ['changed full plan',{[phase+'/complete']:compact()},{[phase]:{...historical,plan:{...plan,inputHash:h('wrong')}}},/plan\/completion hash mismatch/],
] as const)test('rejects '+name+' before loading input/evidence',()=>{assert.throws(()=>selectAdaptiveReleaseMilestoneHistory(phase,new J(values) as any,history as any),pattern);});
test('rejects a changed nested adopted receipt',()=>{const linked=anchor('launch-binding',{...compact(),readbackHash:h('changed')});assert.throws(()=>selectAdaptiveReleaseMilestoneHistory(phase,new J({'launch-binding/complete':linked.compact}) as any,{[phase]:historical,'launch-binding':linked.dependency}),/nested compact link changed/);});
test('rejects an adopted receipt whose anchor is not journal linked',()=>{const linked=anchor('launch-binding');assert.throws(()=>selectAdaptiveReleaseMilestoneHistory(phase,new J({}) as any,{[phase]:historical,'launch-binding':linked.dependency}),/compact milestone receipt missing/);});
test('rejects multi-hop receipt inference',()=>{const linked=anchor('launch-binding'),outer=anchor('execution-cutover',linked.compact,'launch-binding');assert.throws(()=>selectAdaptiveReleaseMilestoneHistory(phase,new J({'execution-cutover/complete':outer.compact}) as any,{[phase]:historical,'launch-binding':linked.dependency,'execution-cutover':outer.dependency}),/compact milestone receipt missing/);});
test('rejects ambiguous journal-linked adopted receipts',()=>{const first=anchor('launch-binding'),second=anchor('execution-cutover');assert.throws(()=>selectAdaptiveReleaseMilestoneHistory(phase,new J({'launch-binding/complete':first.compact,'execution-cutover/complete':second.compact}) as any,{[phase]:historical,'launch-binding':first.dependency,'execution-cutover':second.dependency}),/ambiguous historical compact milestone receipt/);});
test('loads only the selected content-addressed input and readback',()=>{const calls:string[]=[],history=createAdaptiveReleaseMilestoneHistory({account:'000000000000',journal:new J({[phase+'/complete']:compact()}) as any,
 historical:{[phase]:historical},inputs:{load:(p:any,hash:any,account:any)=>{calls.push('input:'+p+':'+hash+':'+account);return {kind:'input'} as any;}},
 evidence:{loadPhaseReadback:(p:any,value:any,account:any)=>{calls.push('readback:'+p+':'+value.planHash+':'+account);return {qualified:{},retained:{}};}}});
 assert.deepEqual(history.input(phase),{kind:'input'});assert.deepEqual(history.readback(phase),{qualified:{},retained:{}});
 assert.deepEqual(calls,[`input:${phase}:${plan.inputHash}:000000000000`,`readback:${phase}:${completion.planHash}:000000000000`]);});
test('missing content-addressed evidence fails without any AWS surface',()=>{let awsCalls=0;const history=createAdaptiveReleaseMilestoneHistory({account:'000000000000',journal:new J({[phase+'/complete']:compact()}) as any,
 historical:{[phase]:historical},inputs:{load:()=>{throw Error('input evidence missing')}},evidence:{loadPhaseReadback:()=>{throw Error('readback evidence missing')}}});
 assert.throws(()=>history.input(phase),/input evidence missing/);assert.throws(()=>history.readback(phase),/readback evidence missing/);assert.equal(awsCalls,0);});
