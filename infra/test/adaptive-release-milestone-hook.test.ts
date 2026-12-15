import test from 'node:test';import assert from 'node:assert/strict';
import {adaptiveReleaseAuxiliaryPlan,createAdaptiveReleaseMilestoneHook} from '../scripts/support/adaptive-release-milestone-hook.js';import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';import {adaptiveReleaseAuxiliaryKinds,type AdaptiveReleaseAuxiliaryKind} from '../lib/adaptive-release-auxiliary.js';
const h=(s:string)=>releaseHash(s),completed:any={at:1000,templateHash:h('t'),otherStackHash:h('o'),planHash:h('p'),qualifiedReadbackHash:h('q'),retainedResourceReadbackHash:h('r'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
const releaseGroup=()=>({schemaVersion:'14B.adaptive-release-group.1',approvalId:'LOCAL-MILESTONE',issuedAt:900,expiresAt:1900,
 approvedInventoryHash:h('inventory'),initialStackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':h('execution'),'AdaptiveRhoPlatform-dev-ControlPlane':h('control')}});
class J{m=new Map<string,any>();get(k:string){return this.m.get(k)}putExclusive(k:string,v:any){assert(!this.m.has(k));this.m.set(k,structuredClone(v));}}
test('launch boundary performs both approved milestones once and returns stable hashes',async()=>{const journal=new J();journal.m.set('controller-binding/complete',completed);journal.m.set('upstream-iam/complete',completed);let writes=0;
 const context:any={group:releaseGroup(),phase:'launch-binding',completed:{'controller-binding':completed,'upstream-iam':completed},auxiliaryReceipts:{}};
 const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>({payloadHash:h(kind+'-payload'),identityHash:h(kind+'-identity'),ports:{now:()=>1000,inspect:async()=>null,put:async(p:any)=>{writes++;return{schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(p),payloadHash:p.payloadHash,identityHash:p.identityHash,observedAt:1000};}}});
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async(_c,p)=>releaseHash(p)});
 journal.m.set('group/plan',{group:context.group,selected:adaptiveReleasePhases,external:{}});
 const first=await hook(context,'execute');assert.deepEqual(Object.keys(first).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);assert.equal(writes,3);
 const second=await hook({...context,auxiliaryReceipts:first},'execute');assert.deepEqual(second,first);assert.equal(writes,3);
});
test('prepare/reconcile cannot create a missing milestone',async()=>{const journal=new J();journal.m.set('controller-binding/complete',completed);journal.m.set('upstream-iam/complete',completed);const context:any={group:releaseGroup(),phase:'launch-binding',completed:{'controller-binding':completed,'upstream-iam':completed},auxiliaryReceipts:{}};
 const provider=(kind:any)=>async()=>({payloadHash:h(kind),identityHash:h(kind+'i'),ports:{now:()=>1000,inspect:async()=>null,put:async()=>{throw Error('write')}}});
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async()=>undefined});journal.m.set('group/plan',{group:context.group,selected:adaptiveReleasePhases,external:{}});await assert.rejects(hook(context,'prepare'),/absent/);
});
test('intermediate phases carry receipts without constructing later milestones',async()=>{const journal=new J(),calls:string[]=[];
 const context:any={group:releaseGroup(),phase:'disabled-hosts',completed:{},auxiliaryReceipts:{'scientific-launch-plan':h('launch-plan-receipt')}};
 const provider=(kind:any)=>async()=>{calls.push(kind);return {payloadHash:h(kind),identityHash:h(kind+'i'),ports:{now:()=>1000,inspect:async()=>null,put:async()=>{throw Error('unexpected write')}}}};
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async()=>h('authority')});
 assert.deepEqual(await hook(context,'execute'),context.auxiliaryReceipts);assert.deepEqual(calls,[]);
});
test('auxiliary plan accepts only current or coordinator-verified historical predecessor',()=>{
 const recipe={payloadHash:h('payload'),identityHash:h('identity')},base:any={group:releaseGroup(),phase:'launch-binding',completed:{},historicalCompleted:{}};
 const current=adaptiveReleaseAuxiliaryPlan({...base,completed:{'controller-binding':completed}},'launch-capsule',recipe);
 const historical=adaptiveReleaseAuxiliaryPlan({...base,historicalCompleted:{'controller-binding':completed}},'launch-capsule',recipe);
 assert.equal(current.predecessorReceiptHash,releaseHash(completed));assert.deepEqual(historical,current);
 assert.throws(()=>adaptiveReleaseAuxiliaryPlan(base,'launch-capsule',recipe),/auxiliary predecessor has not completed/);
});
test('historical launch boundary verifies compact durable links and performs each milestone once',async()=>{const journal=new J(),compact=(phase:string)=>({schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:completed.templateHash,
 readbackHash:releaseHash({qualifiedReadbackHash:completed.qualifiedReadbackHash,retainedResourceReadbackHash:completed.retainedResourceReadbackHash}),approvalEvidenceHash:completed.planHash});
 journal.m.set('controller-binding/complete',compact('controller-binding'));journal.m.set('upstream-iam/complete',compact('upstream-iam'));let writes=0;
 const context:any={group:releaseGroup(),phase:'launch-binding',completed:{},historicalCompleted:{'controller-binding':completed,'upstream-iam':completed},auxiliaryReceipts:{}};
 const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>({payloadHash:h(kind+'-historical-payload'),identityHash:h(kind+'-historical-identity'),ports:{now:()=>1000,inspect:async()=>null,put:async(p:any)=>{writes++;return{schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(p),payloadHash:p.payloadHash,identityHash:p.identityHash,observedAt:1000};}}});
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async(_c,p)=>releaseHash(p)});
 journal.m.set('group/plan',{group:context.group,selected:adaptiveReleasePhases,external:{}});
 const result=await hook(context,'execute');assert.deepEqual(Object.keys(result).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);assert.equal(writes,3);
});
test('historical launch boundary rejects an unlinked compact journal receipt before AWS inspection',async()=>{const journal=new J();journal.m.set('controller-binding/complete',{schemaVersion:'14B.external-release-dependency.1',phase:'controller-binding',installedTemplateHash:h('wrong'),readbackHash:h('wrong-readback'),approvalEvidenceHash:completed.planHash});let calls=0;
 const context:any={group:releaseGroup(),phase:'launch-binding',completed:{},historicalCompleted:{'controller-binding':completed,'upstream-iam':completed},auxiliaryReceipts:{'scientific-launch-plan':h('existing-plan')}};
 const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>({payloadHash:h(kind+'-payload'),identityHash:h(kind+'-identity'),ports:{now:()=>1000,inspect:async()=>{calls++;return null},put:async()=>{calls++;throw Error('must not write')}}});
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async(_c,p)=>releaseHash(p)});
 await assert.rejects(hook(context,'execute'),/historical auxiliary predecessor link changed/);assert.equal(calls,0);
});
test('hash-bound auxiliary adoptions never call inspect or put and reject changed payloads',async()=>{const journal=new J(),compact=(phase:string)=>({schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:completed.templateHash,
 readbackHash:releaseHash({qualifiedReadbackHash:completed.qualifiedReadbackHash,retainedResourceReadbackHash:completed.retainedResourceReadbackHash}),approvalEvidenceHash:completed.planHash});
 journal.m.set('controller-binding/complete',compact('controller-binding'));journal.m.set('upstream-iam/complete',compact('upstream-iam'));let calls=0;
 const context:any={group:releaseGroup(),phase:'launch-binding',completed:{},historicalCompleted:{'controller-binding':completed,'upstream-iam':completed},auxiliaryReceipts:{'scientific-launch-plan':h('existing-plan')}};
 const recipe=(kind:AdaptiveReleaseAuxiliaryKind)=>({payloadHash:h(kind+'-adopted-payload'),identityHash:h(kind+'-adopted-identity')});
 const adoption=(kind:'launch-capsule'|'scientific-upstream-routing')=>{const plan=adaptiveReleaseAuxiliaryPlan(context,kind,recipe(kind));return {schemaVersion:'14B.adaptive-release-auxiliary-adoption.1' as const,plan,
  receipt:{schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(plan),payloadHash:plan.payloadHash,identityHash:plan.identityHash,observedAt:1000}};};
 const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>({...recipe(kind),ports:{now:()=>1000,inspect:async()=>{calls++;throw Error('inspect forbidden')},put:async()=>{calls++;throw Error('put forbidden')}}});
 const adoptions={"launch-capsule":adoption('launch-capsule'),"scientific-upstream-routing":adoption('scientific-upstream-routing')};
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async()=>{throw Error('authorization forbidden')},adoptions});
 const result=await hook(context,'execute');assert.equal(calls,0);assert.deepEqual(Object.keys(result).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
 const changed=structuredClone(adoptions);changed['launch-capsule'].plan.payloadHash=h('changed');
 const bad=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),authorize:async()=>h('unused'),adoptions:changed});
 await assert.rejects(bad(context,'execute'));assert.equal(calls,0);
});
test('post-launch continuation adopts the complete historical milestone set without adapter calls',async()=>{
 const journal=new J(),priorGroup=releaseGroup(),currentGroup={...releaseGroup(),approvalId:'LOCAL-POST-LAUNCH'},priorPlan=(phase:string)=>({phase,marker:'immutable-'+phase});
 const controllerPlan=priorPlan('controller-binding'),upstreamPlan=priorPlan('upstream-iam');
 const controllerCompletion={...completed,planHash:releaseHash(controllerPlan)},upstreamCompletion={...completed,planHash:releaseHash(upstreamPlan)};
 const context:any={group:currentGroup,phase:'execution-cutover',completed:{},historicalCompleted:{'controller-binding':controllerCompletion,'upstream-iam':upstreamCompletion},auxiliaryReceipts:{}};
 const recipes=Object.fromEntries(adaptiveReleaseAuxiliaryKinds.map(kind=>[kind,{payloadHash:h(kind+'-post-payload'),identityHash:h(kind+'-post-identity')}])) as any;
 const priorContext:any={...context,group:priorGroup};
 const makeAdoption=(kind:AdaptiveReleaseAuxiliaryKind)=>{const plan=adaptiveReleaseAuxiliaryPlan(priorContext,kind,recipes[kind]);return {schemaVersion:'14B.adaptive-release-auxiliary-adoption.1' as const,plan,
  receipt:{schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(plan),payloadHash:plan.payloadHash,identityHash:plan.identityHash,observedAt:1000},
  ...(kind==='scientific-launch-plan'?{historicalBaseline:{group:priorGroup,selected:[...adaptiveReleasePhases],external:{}}}:{})};};
 const adoptions=Object.fromEntries(adaptiveReleaseAuxiliaryKinds.map(kind=>[kind,makeAdoption(kind)])) as any;
 journal.m.set('group/plan',{group:currentGroup,selected:['execution-cutover','parent-cutover','upstream-activation'],external:{'launch-binding':{}},historical:{
  'controller-binding':{plan:controllerPlan,completion:controllerCompletion},'upstream-iam':{plan:upstreamPlan,completion:upstreamCompletion}},auxiliaryAdoptions:adoptions});
 let providers=0,adapterCalls=0;const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>{providers++;return {...recipes[kind],ports:{now:()=>1000,
  inspect:async()=>{adapterCalls++;throw Error('inspect forbidden')},put:async()=>{adapterCalls++;throw Error('put forbidden')}}};};
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),
  authorize:async()=>{throw Error('authorization forbidden')},adoptions});
 const result=await hook(context,'execute');assert.equal(providers,3);assert.equal(adapterCalls,0);
 assert.deepEqual(Object.keys(result).sort(),[...adaptiveReleaseAuxiliaryKinds].sort());
 for(const kind of adaptiveReleaseAuxiliaryKinds)assert.equal(result[kind],releaseHash(adoptions[kind].receipt));
 const changed=structuredClone(adoptions);changed['scientific-launch-plan'].historicalBaseline.group.approvedInventoryHash=h('changed-inventory');
 const bad=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),
  authorize:async()=>{throw Error('authorization forbidden')},adoptions:changed});
 await assert.rejects(bad(context,'execute'),/historical release baseline changed/);assert.equal(adapterCalls,0);
});
test('post-launch continuation rejects partial adoption before recipes or adapters',async()=>{
 const journal=new J(),context:any={group:{...releaseGroup(),approvalId:'LOCAL-PARTIAL'},phase:'execution-cutover',completed:{},historicalCompleted:{},auxiliaryReceipts:{}};
 let providers=0;const provider=async()=>{providers++;throw Error('provider forbidden')};
 const partial:any={'scientific-launch-plan':{schemaVersion:'14B.adaptive-release-auxiliary-adoption.1',plan:{},receipt:{}}};
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider as any,launch:provider as any,routing:provider as any,authorize:async()=>undefined,adoptions:partial});
 await assert.rejects(hook(context,'execute'),/all auxiliary adoptions or exact plan\/routing adoptions/);assert.equal(providers,0);
});
test('post-launch continuation adopts plan and routing and permits exactly one fresh capsule',async()=>{
 const journal=new J(),priorGroup=releaseGroup(),currentGroup={...releaseGroup(),approvalId:'LOCAL-FRESH-CAPSULE'},priorPlan=(phase:string)=>({phase,marker:'immutable-'+phase});
 const controllerPlan=priorPlan('controller-binding'),upstreamPlan=priorPlan('upstream-iam'),controllerCompletion={...completed,planHash:releaseHash(controllerPlan)},upstreamCompletion={...completed,planHash:releaseHash(upstreamPlan)};
 const context:any={group:currentGroup,phase:'execution-cutover',completed:{},historicalCompleted:{'controller-binding':controllerCompletion,'upstream-iam':upstreamCompletion},auxiliaryReceipts:{}};
 const recipes=Object.fromEntries(adaptiveReleaseAuxiliaryKinds.map(kind=>[kind,{payloadHash:h(kind+'-mixed-payload'),identityHash:h(kind+'-mixed-identity')}])) as any,priorContext:any={...context,group:priorGroup};
 const adoption=(kind:'scientific-launch-plan'|'scientific-upstream-routing')=>{const plan=adaptiveReleaseAuxiliaryPlan(priorContext,kind,recipes[kind]);return {schemaVersion:'14B.adaptive-release-auxiliary-adoption.1' as const,plan,
  receipt:{schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(plan),payloadHash:plan.payloadHash,identityHash:plan.identityHash,observedAt:1000},
  ...(kind==='scientific-launch-plan'?{historicalBaseline:{group:priorGroup,selected:[...adaptiveReleasePhases],external:{}}}:{})};};
 const adoptions:any={'scientific-launch-plan':adoption('scientific-launch-plan'),'scientific-upstream-routing':adoption('scientific-upstream-routing')};
 journal.m.set('group/plan',{group:currentGroup,selected:['execution-cutover','parent-cutover','upstream-activation'],external:{'launch-binding':{}},historical:{
  'controller-binding':{plan:controllerPlan,completion:controllerCompletion},'upstream-iam':{plan:upstreamPlan,completion:upstreamCompletion}},auxiliaryAdoptions:adoptions});
 let inspections=0,writes=0;const provider=(kind:AdaptiveReleaseAuxiliaryKind)=>async()=>({...recipes[kind],ports:{now:()=>1000,inspect:async()=>{inspections++;return null},put:async(plan:any)=>{writes++;return {
  schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind,planHash:releaseHash(plan),payloadHash:plan.payloadHash,identityHash:plan.identityHash,observedAt:1000};}}});
 const hook=createAdaptiveReleaseMilestoneHook({journal:journal as any,plan:provider('scientific-launch-plan'),launch:provider('launch-capsule'),routing:provider('scientific-upstream-routing'),
  authorize:async(_context,plan)=>releaseHash(plan),adoptions});
 const result=await hook(context,'execute');assert.equal(inspections,1);assert.equal(writes,1);assert.deepEqual(Object.keys(result).sort(),[...adaptiveReleaseAuxiliaryKinds].sort());
 assert.equal(result['scientific-launch-plan'],releaseHash(adoptions['scientific-launch-plan'].receipt));assert.equal(result['scientific-upstream-routing'],releaseHash(adoptions['scientific-upstream-routing'].receipt));
});
