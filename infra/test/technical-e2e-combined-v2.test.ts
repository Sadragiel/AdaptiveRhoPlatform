import test from 'node:test';import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertTechnicalE2eWriteWindowV2,executeTechnicalE2eCombinedV2,inspectTechnicalE2eCombinedPacketV2,
  technicalE2eCombinedStepsV2,type TechnicalE2eCombinedPacketV2} from '../lib/technical-e2e-combined-v2.js';

const now=1_800_000_000;
const activeBaseline={schemaVersion:'14B.active-binding-baseline.1'};
const capsuleAdoption={schemaVersion:'14B.adaptive-release-auxiliary-adoption.1',plan:{kind:'launch-capsule'},receipt:{kind:'launch-capsule'}};
const packet=():TechnicalE2eCombinedPacketV2=>({schemaVersion:'14B.technical-e2e-combined-packet.6',
 approvalId:'ADAPTIVE-TECHNICAL-E2E-20261005130000',issuedAt:now-28800,expiresAt:now+28800,
 serviceWindow:{deadline:now+28800,rateExpiry:now+32400,rateId:'technical-e2e'},sourceInventoryHash:'sha256:'+'1'.repeat(64),
 timing:{maximumServiceWindowSeconds:57600,minimumApplyRemainingSeconds:28800,minimumWriteRemainingSeconds:1800},
 deploymentPacket:{run:{phases:['launch-binding'],manifest:{maximumCloudFormationWrites:3},auxiliaryAdoptions:{'launch-capsule':capsuleAdoption,
  'scientific-launch-plan':{},'scientific-upstream-routing':{}}},pins:{binding:{activeBaseline,controller:{deadline:now+28800}}},
  milestones:{parentRegistration:{deadline:now+28800},specification:{deadline:now+28800},budget:{deadline:now+28800}}},
 freshnessInstallation:{mode:'active-launch-binding-renewal-with-capsule-adoption',diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  completedChainHash:contentHash(Buffer.from(JSON.stringify(activeBaseline))),capsuleAdoptionHash:contentHash(Buffer.from(JSON.stringify(capsuleAdoption)))},
 routingRenewal:{beforeDigest:'sha256:'+'2'.repeat(64),afterDigest:'sha256:'+'3'.repeat(64),changedPaths:['launch.deadline']},
 operator:{plan:{},planHash:'sha256:'+'4'.repeat(64),cost:{},deploymentEvidence:{}},
 limits:{maximumCloudFormationWrites:3,maximumCapsulePublications:0,maximumRoutingRenewalWrites:1,maximumOperatorMutationCalls:4,
  maximumParentReservedMicroUsd:832440,maximumAdaptiveReservedMicroUsd:167000,combinedReservedMicroUsd:999440,workflowStarts:1,automaticRetries:false},
 monitoring:{maximumWorkers:2,maximumTelemetryPerWorker:8,emergencyStopRequired:true,dissertationEvidence:false},
 directories:{combinedJournal:'artifacts/pre-pilot/technical-e2e-x/combined-journal',operatorJournal:'artifacts/pre-pilot/technical-e2e-x/operator-journal'}});

function memoryJournal(hash:string,statuses:Record<string,'absent'|'pending'|'verified'>={}){
 const evidence:Record<string,string>={};return{packetHash:hash,status:async(s:string)=>statuses[s]??'absent',
  claim:async(s:string)=>{assert.equal(statuses[s]??'absent','absent');statuses[s]='pending';},
  acknowledge:async(s:string,_n:number,h:string)=>{assert.equal(statuses[s],'pending');statuses[s]='verified';evidence[s]=h;},
  evidence:async(s:string)=>evidence[s]};
}

test('combined protocol executes one bounded prefix in order',async()=>{
 const p=packet(),h=contentHash(Buffer.from(JSON.stringify(p)+'\n')),journal=memoryJournal(h),events:string[]=[];
 const result=await executeTechnicalE2eCombinedV2(p,h,journal as any,{preflight:async()=>{events.push('preflight');},
  mutate:async(_p,s)=>{events.push('mutate:'+s);},verify:async(_p,s)=>{events.push('verify:'+s);return 'sha256:'+String(5+technicalE2eCombinedStepsV2.indexOf(s)).repeat(64);}},()=>now);
 assert.equal(result.status,'PASS_TECHNICAL_E2E');assert.deepEqual(events,['preflight','mutate:freshness-installation','verify:freshness-installation',
  'mutate:routing-renewal','verify:routing-renewal','mutate:operator-submission','verify:operator-submission','verify:result-verification']);
});

test('pending intent and non-prefix state stop without mutation',async()=>{
 const p=packet(),h=contentHash(Buffer.from(JSON.stringify(p)+'\n')),mutations:string[]=[];
 await assert.rejects(()=>executeTechnicalE2eCombinedV2(p,h,memoryJournal(h,{'routing-renewal':'pending'}) as any,
  {preflight:async()=>{},mutate:async(_p,s)=>{mutations.push(s);},verify:async()=>`sha256:${'a'.repeat(64)}`},()=>now),/reconciliation required/);
 assert.deepEqual(mutations,[]);
 await assert.rejects(()=>executeTechnicalE2eCombinedV2(p,h,memoryJournal(h,{'routing-renewal':'verified'}) as any,
  {preflight:async()=>{},mutate:async()=>{},verify:async()=>`sha256:${'a'.repeat(64)}`},()=>now),/non-prefix/);
});

test('expired windows, changed limits and wrong approval hash fail closed',async()=>{
 const p=packet();assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(p,now+28801));
 assert.throws(()=>inspectTechnicalE2eCombinedPacketV2({...p,limits:{...p.limits,workflowStarts:2 as 1}},now));
 const h=contentHash(Buffer.from(JSON.stringify(p)+'\n'));
 await assert.rejects(()=>executeTechnicalE2eCombinedV2(p,'sha256:'+'f'.repeat(64),memoryJournal(h) as any,
  {preflight:async()=>{},mutate:async()=>{},verify:async()=>h},()=>now),/exact combined packet approval/);
});

test('apply refuses a tight start window and writes have a final call-bound reserve',async()=>{
 const p=packet(),h=contentHash(Buffer.from(JSON.stringify(p)+'\n')),events:string[]=[];
 await assert.rejects(()=>executeTechnicalE2eCombinedV2(p,h,memoryJournal(h) as any,
  {preflight:async()=>{events.push('preflight');},mutate:async()=>{events.push('mutate');},verify:async()=>h},()=>now+1),/requires 28800s remaining/);
 assert.deepEqual(events,[]);
 assert.equal(assertTechnicalE2eWriteWindowV2(p,p.serviceWindow.deadline-1800,'fixture-write'),1800);
 assert.throws(()=>assertTechnicalE2eWriteWindowV2(p,p.serviceWindow.deadline-1799,'fixture-write'),/write window exhausted/);
 for(const mutate of [(x:any)=>x.timing.minimumApplyRemainingSeconds=28799,
  (x:any)=>x.timing.minimumWriteRemainingSeconds=1799,(x:any)=>x.serviceWindow.deadline++]){
  const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));
 }
});

test('deadline mismatch is rejected before any combined mutation',()=>{
 const p=packet() as any;
 for(const change of [
  (x:any)=>x.deploymentPacket.pins.binding.controller.deadline--,
  (x:any)=>x.deploymentPacket.milestones.parentRegistration.deadline--,
  (x:any)=>x.deploymentPacket.milestones.specification.deadline--,
  (x:any)=>x.deploymentPacket.milestones.budget.deadline--,
 ]){const changed=structuredClone(p);change(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now),/deadline differs/);}
});

test('capsule adoption is exact and publication capacity remains zero',()=>{
 const p=packet();inspectTechnicalE2eCombinedPacketV2(p,now);
 const changed=structuredClone(p) as any;changed.deploymentPacket.run.auxiliaryAdoptions['launch-capsule'].receipt.kind='other';
 assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));
 const missing=structuredClone(p) as any;delete missing.deploymentPacket.run.auxiliaryAdoptions['launch-capsule'];
 assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(missing,now));
});

test('fresh capsule is exact and publication capacity is exactly one',()=>{
 const p=packet() as any,completion={templateHash:'sha256:'+'a'.repeat(64),otherStackHash:'sha256:'+'b'.repeat(64),
  planHash:'sha256:'+'c'.repeat(64),qualifiedReadbackHash:'sha256:'+'d'.repeat(64),retainedResourceReadbackHash:'sha256:'+'e'.repeat(64),
  activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE',at:now-100},capsulePlan={schemaVersion:'14B.adaptive-release-auxiliary.1',
  kind:'launch-capsule',approvalId:p.approvalId,afterPhase:'controller-binding',predecessorReceiptHash:'',payloadHash:'sha256:'+'6'.repeat(64),
  identityHash:'sha256:'+'7'.repeat(64),issuedAt:p.issuedAt,expiresAt:p.expiresAt};
 p.deploymentPacket.run.historicalDependencies={'controller-binding':{completion}};capsulePlan.predecessorReceiptHash=(awaitHash(completion));
 delete p.deploymentPacket.run.auxiliaryAdoptions['launch-capsule'];p.deploymentPacket.run.auxiliaryAdoptions['scientific-launch-plan']={};
 p.deploymentPacket.run.auxiliaryAdoptions['scientific-upstream-routing']={};p.limits.maximumCapsulePublications=1;
 p.freshnessInstallation={mode:'active-launch-binding-renewal-with-fresh-capsule',diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  preflightEvidenceHash:'sha256:'+'8'.repeat(64),completedChainHash:contentHash(Buffer.from(JSON.stringify(activeBaseline))),capsulePlan,
  capsulePlanHash:awaitHash(capsulePlan),capsulePayloadHash:capsulePlan.payloadHash,capsuleIdentityHash:capsulePlan.identityHash};
 inspectTechnicalE2eCombinedPacketV2(p,now);
 for(const mutate of [
  (x:any)=>x.freshnessInstallation.capsulePlan.payloadHash='sha256:'+'9'.repeat(64),
  (x:any)=>x.limits.maximumCapsulePublications=0,
  (x:any)=>x.deploymentPacket.run.auxiliaryAdoptions['launch-capsule']={},
  (x:any)=>x.freshnessInstallation.mode='unknown',
 ]){const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));}
});

test('completed freshness adoption permits no deployment or capsule writes',()=>{
 const p=packet() as any;p.limits.maximumCloudFormationWrites=0;p.limits.maximumCapsulePublications=0;
 p.freshnessInstallation={mode:'completed-active-launch-binding-adoption',diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  completedChainHash:contentHash(Buffer.from(JSON.stringify(activeBaseline))),priorPacketHash:'sha256:'+'8'.repeat(64),
  groupCompletionHash:'sha256:'+'9'.repeat(64),launchCompletionHash:'sha256:'+'a'.repeat(64),capsuleReceiptHash:'sha256:'+'b'.repeat(64)};
 inspectTechnicalE2eCombinedPacketV2(p,now);
 for(const mutate of [(x:any)=>x.limits.maximumCloudFormationWrites=3,(x:any)=>x.limits.maximumCapsulePublications=1,
  (x:any)=>x.freshnessInstallation.launchCompletionHash='bad']){const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));}
});

test('pending-intent freshness reconciliation permits no deployment or capsule writes',()=>{
 const p=packet() as any;p.limits.maximumCloudFormationWrites=0;p.limits.maximumCapsulePublications=0;
 p.freshnessInstallation={mode:'reconciled-active-launch-binding-adoption',diagnosticEvidenceHash:'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12',
  completedChainHash:contentHash(Buffer.from(JSON.stringify(activeBaseline))),priorPacketHash:'sha256:'+'8'.repeat(64),
  freshnessIntentHash:'sha256:'+'9'.repeat(64),launchCompletionHash:'sha256:'+'a'.repeat(64),
  launchCompletionEvidenceHash:'sha256:'+'c'.repeat(64),capsuleReceiptHash:'sha256:'+'b'.repeat(64)};
 inspectTechnicalE2eCombinedPacketV2(p,now);
 for(const mutate of [(x:any)=>x.limits.maximumCloudFormationWrites=3,(x:any)=>x.limits.maximumCapsulePublications=1,
  (x:any)=>x.freshnessInstallation.freshnessIntentHash='bad']){const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));}
});

test('v7 routing adoption permits zero routing writes and binds the stopped prefix',()=>{
 const p=packet() as any;p.schemaVersion='14B.technical-e2e-combined-packet.7';p.limits.maximumRoutingRenewalWrites=0;
 const prior='artifacts/pre-pilot/technical-e2e-prior';p.routingAdoption={mode:'completed-routing-no-write-adoption',priorPacketHash:'sha256:'+'8'.repeat(64),
  priorCombinedJournal:prior+'/combined-journal',priorOperatorJournal:prior+'/operator-journal',freshnessAckHash:'sha256:'+'9'.repeat(64),
  routingAckHash:'sha256:'+'a'.repeat(64),operatorIntentHash:'sha256:'+'b'.repeat(64),operatorJournalAbsenceHash:'sha256:'+'c'.repeat(64)};
 inspectTechnicalE2eCombinedPacketV2(p,now);
 for(const mutate of [(x:any)=>x.limits.maximumRoutingRenewalWrites=1,(x:any)=>delete x.routingAdoption,
  (x:any)=>x.routingAdoption.priorOperatorJournal='artifacts/pre-pilot/other/operator-journal']){const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));}
 const legacy=packet() as any;legacy.routingAdoption=structuredClone(p.routingAdoption);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(legacy,now));
});

test('completed register prefix reduces the remaining operator mutation bound to three',()=>{
 const p=packet() as any,prior='artifacts/pre-pilot/technical-e2e-prior';p.limits.maximumOperatorMutationCalls=3;
 p.directories.operatorJournal=prior+'/operator-journal';p.operatorAdoption={mode:'completed-register-prefix-no-write-adoption',
  priorPacket:prior+'/packet.json',priorPacketHash:'sha256:'+'8'.repeat(64),priorCombinedJournal:prior+'/combined-journal',
  priorOperatorJournal:prior+'/operator-journal',combinedOperatorIntentHash:'sha256:'+'9'.repeat(64),registerIntentHash:'sha256:'+'a'.repeat(64),
  registerAckHash:'sha256:'+'b'.repeat(64),reconciliationEvidence:prior+'/evidence.json',reconciliationEvidenceHash:'sha256:'+'c'.repeat(64)};
 inspectTechnicalE2eCombinedPacketV2(p,now);
 for(const mutate of [(x:any)=>x.limits.maximumOperatorMutationCalls=4,(x:any)=>x.operatorAdoption.registerAckHash='bad',
  (x:any)=>x.directories.operatorJournal='artifacts/pre-pilot/other/operator-journal']){
  const changed=structuredClone(p);mutate(changed);assert.throws(()=>inspectTechnicalE2eCombinedPacketV2(changed,now));
 }
});

function awaitHash(value:unknown){
 // releaseHash is deliberately reproduced through the same canonical JSON
 // boundary used by these object-only fixtures.
 return contentHash(Buffer.from(JSON.stringify(value)));
}

test('verified prefix is rechecked and never mutated again',async()=>{
 const p=packet(),h=contentHash(Buffer.from(JSON.stringify(p)+'\n')),statuses:any={'freshness-installation':'verified'},journal=memoryJournal(h,statuses),
  first='sha256:'+'5'.repeat(64);(journal as any).evidence=async(s:string)=>s==='freshness-installation'?first:undefined;
 const mutations:string[]=[];await executeTechnicalE2eCombinedV2(p,h,journal as any,{preflight:async()=>{},mutate:async(_p,s)=>{mutations.push(s);},
  verify:async(_p,s)=>s==='freshness-installation'?first:'sha256:'+String(5+technicalE2eCombinedStepsV2.indexOf(s)).repeat(64)},()=>now);
 assert(!mutations.includes('freshness-installation'));
});
