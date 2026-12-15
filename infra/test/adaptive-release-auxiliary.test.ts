import test from 'node:test';import assert from 'node:assert/strict';
import {advanceAdaptiveReleaseAuxiliary,type AdaptiveReleaseAuxiliaryPlan} from '../lib/adaptive-release-auxiliary.js';
import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';
const h=(n:string)=>'sha256:'+n.padEnd(64,'0');
class J{m=new Map<string,any>();get(k:string){return this.m.get(k)}putExclusive(k:string,v:any){assert(!this.m.has(k));this.m.set(k,structuredClone(v));}}
const plan:AdaptiveReleaseAuxiliaryPlan={schemaVersion:'14B.adaptive-release-auxiliary.1',kind:'launch-capsule',approvalId:'ADAPTIVE-RELEASE-1',afterPhase:'controller-binding',predecessorReceiptHash:h('1'),payloadHash:h('2'),identityHash:h('3'),issuedAt:100,expiresAt:200};
const complete={at:100,templateHash:h('4'),otherStackHash:h('5'),planHash:h('6'),qualifiedReadbackHash:h('7'),retainedResourceReadbackHash:h('8'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
const receipt=(at=110)=>({schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind:'launch-capsule' as const,planHash:releaseHash(plan),payloadHash:h('2'),identityHash:h('3'),observedAt:at});
test('performs one approved conditional write and resumes from receipt',async()=>{const j=new J();j.m.set('controller-binding/complete',complete);plan.predecessorReceiptHash=releaseHash(complete);let writes=0;
 const ports={now:()=>110,inspect:async()=>null,put:async()=>{writes++;return receipt()}};const r=await advanceAdaptiveReleaseAuxiliary(plan,j as any,ports,'execute',releaseHash(plan));assert.equal(r.status,'complete');assert.equal(writes,1);
 const r2=await advanceAdaptiveReleaseAuxiliary(plan,j as any,{...ports,put:async()=>{throw Error('must not write')}} as any,'execute',releaseHash(plan));assert.equal(r2.status,'already-complete');});
test('lost acknowledgement never resends the write',async()=>{const j=new J();j.m.set('controller-binding/complete',complete);plan.predecessorReceiptHash=releaseHash(complete);j.m.set('auxiliary-launch-capsule/plan',plan);j.m.set('auxiliary-launch-capsule/put-intent',{planHash:releaseHash(plan),payloadHash:h('2'),identityHash:h('3')});
 let writes=0;const r=await advanceAdaptiveReleaseAuxiliary(plan,j as any,{now:()=>111,inspect:async()=>null,put:async()=>{writes++;return receipt()}} as any,'execute',releaseHash(plan));assert.equal(r.status,'needs-read-only-reconciliation');assert.equal(writes,0);});
test('matching preexisting publication is adopted without write and drift fails',async()=>{const j=new J();j.m.set('controller-binding/complete',complete);plan.predecessorReceiptHash=releaseHash(complete);let writes=0;
 const r=await advanceAdaptiveReleaseAuxiliary(plan,j as any,{now:()=>112,inspect:async()=>receipt(112),put:async()=>{writes++;return receipt()}} as any,'execute',releaseHash(plan));assert.equal(r.status,'complete');assert.equal(writes,0);
 const bad={...receipt(112),payloadHash:h('9')};const j2=new J();j2.m.set('controller-binding/complete',complete);await assert.rejects(()=>advanceAdaptiveReleaseAuxiliary(plan,j2 as any,{now:()=>112,inspect:async()=>bad,put:async()=>bad} as any,'execute',releaseHash(plan)));});
test('durable completion remains resumable after the live-observation freshness window',async()=>{const j=new J();j.m.set('controller-binding/complete',complete);plan.predecessorReceiptHash=releaseHash(complete);j.m.set('auxiliary-launch-capsule/plan',structuredClone(plan));j.m.set('auxiliary-launch-capsule/complete',receipt(110));
 const r=await advanceAdaptiveReleaseAuxiliary(plan,j as any,{now:()=>5000,inspect:async()=>{throw Error('historical receipt must not call AWS')},put:async()=>{throw Error('historical receipt must not write')}} as any,'reconcile');assert.equal(r.status,'already-complete');assert.equal(r.awsWrites,0);});

const compact=(phase:string,value:any)=>({schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:value.templateHash,
 readbackHash:releaseHash({qualifiedReadbackHash:value.qualifiedReadbackHash,retainedResourceReadbackHash:value.retainedResourceReadbackHash}),approvalEvidenceHash:value.planHash});
test('historical predecessor is accepted only through its exact compact durable link',async()=>{const p=structuredClone(plan);p.predecessorReceiptHash=releaseHash(complete);const j=new J();j.m.set('controller-binding/complete',compact('controller-binding',complete));let writes=0;
 const ports={now:()=>110,inspect:async()=>null,put:async()=>{writes++;return {...receipt(),planHash:releaseHash(p)}}};
 const result=await advanceAdaptiveReleaseAuxiliary(p,j as any,ports as any,'execute',releaseHash(p),{location:'historical',receipt:complete} as any);
 assert.equal(result.status,'complete');assert.equal(writes,1);
});
for(const [name,mutate] of [
 ['missing compact link',(_value:any,j:J)=>j.m.delete('controller-binding/complete')],
 ['changed template link',(value:any)=>value.installedTemplateHash=h('tampered-template')],
 ['changed readback link',(value:any)=>value.readbackHash=h('tampered-readback')],
 ['changed approval link',(value:any)=>value.approvalEvidenceHash=h('tampered-plan')],
 ['partial compact link',(value:any)=>delete value.readbackHash],
] as const)test('rejects historical predecessor with '+name+' before AWS inspection',async()=>{const p=structuredClone(plan);p.predecessorReceiptHash=releaseHash(complete);const j=new J(),value:any=compact('controller-binding',complete);j.m.set('controller-binding/complete',value);mutate(value,j);let calls=0;
 await assert.rejects(()=>advanceAdaptiveReleaseAuxiliary(p,j as any,{now:()=>110,inspect:async()=>{calls++;return null},put:async()=>{calls++;return receipt()}} as any,'execute',releaseHash(p),{location:'historical',receipt:complete} as any));assert.equal(calls,0);
});
test('rejects a full historical receipt that differs from the pinned plan before AWS inspection',async()=>{const p=structuredClone(plan);p.predecessorReceiptHash=releaseHash(complete);const j=new J();j.m.set('controller-binding/complete',compact('controller-binding',complete));let calls=0;
 await assert.rejects(()=>advanceAdaptiveReleaseAuxiliary(p,j as any,{now:()=>110,inspect:async()=>{calls++;return null},put:async()=>{calls++;return receipt()}} as any,'execute',releaseHash(p),{location:'historical',receipt:{...complete,at:101}} as any),/exact predecessor changed/);assert.equal(calls,0);
});

const group={schemaVersion:'14B.adaptive-release-group.1',approvalId:'ADAPTIVE-CONTINUATION-1',issuedAt:100,expiresAt:200,
 approvedInventoryHash:h('a'),initialStackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':h('b'),'AdaptiveRhoPlatform-dev-ControlPlane':h('c')}};
const historical=(phase:string)=>({phase,completion:{templateHash:h('1'),planHash:h('3'),qualifiedReadbackHash:h('4'),retainedResourceReadbackHash:h('5')}});
const external=(phase:string)=>({schemaVersion:'14B.external-release-dependency.1',phase,installedTemplateHash:h('1'),
 readbackHash:releaseHash({qualifiedReadbackHash:h('4'),retainedResourceReadbackHash:h('5')}),approvalEvidenceHash:h('3')});
const continuation={group,selected:['controller-binding','launch-binding','execution-cutover','parent-cutover','upstream-activation'],
 external:{'disabled-hosts':external('disabled-hosts'),'upstream-iam':external('upstream-iam')},
 historical:{'disabled-hosts':historical('disabled-hosts'),'upstream-iam':historical('upstream-iam')},adoptions:{}};
const launchPlan:AdaptiveReleaseAuxiliaryPlan={schemaVersion:'14B.adaptive-release-auxiliary.1',kind:'scientific-launch-plan',approvalId:group.approvalId,
 afterPhase:'release-baseline',predecessorReceiptHash:releaseHash({group,selected:adaptiveReleasePhases,external:{}}),payloadHash:h('d'),identityHash:h('e'),issuedAt:100,expiresAt:200};
const launchReceipt=(at=110)=>({schemaVersion:'14B.adaptive-release-auxiliary-receipt.1' as const,kind:'scientific-launch-plan' as const,
 planHash:releaseHash(launchPlan),payloadHash:launchPlan.payloadHash,identityHash:launchPlan.identityHash,observedAt:at});

test('normalizes a strict continuation journal to the approved full release baseline',async()=>{const j=new J();j.m.set('group/plan',structuredClone(continuation));let writes=0;
 const result=await advanceAdaptiveReleaseAuxiliary(launchPlan,j as any,{now:()=>110,inspect:async()=>null,put:async()=>{writes++;return launchReceipt()}} as any,'execute',releaseHash(launchPlan));
 assert.equal(result.status,'complete');assert.equal(writes,1);});

for(const [name,mutate] of [
 ['approval id',(value:any)=>value.group.approvalId='ADAPTIVE-CONTINUATION-OTHER'],
 ['group shape',(value:any)=>value.group.unreviewed=true],
 ['selected phases',(value:any)=>value.selected.splice(2,1)],
 ['external dependency omission',(value:any)=>delete value.external['upstream-iam']],
 ['external dependency addition',(value:any)=>value.external.validator=external('validator')],
 ['external dependency body',(value:any)=>value.external['disabled-hosts'].readbackHash=h('9')],
] as const)test('rejects changed durable '+name+' before inspect or write',async()=>{const j=new J(),value:any=structuredClone(continuation);mutate(value);j.m.set('group/plan',value);let calls=0;
 await assert.rejects(()=>advanceAdaptiveReleaseAuxiliary(launchPlan,j as any,{now:()=>110,inspect:async()=>{calls++;return null},put:async()=>{calls++;return launchReceipt()}} as any,'execute',releaseHash(launchPlan)));
 assert.equal(calls,0);});
