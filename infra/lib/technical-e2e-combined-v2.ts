import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {releaseHash} from './adaptive-release-transaction.js';
import type {AdaptiveReleaseAuxiliaryPlan} from './adaptive-release-auxiliary.js';

export const technicalE2eCombinedStepsV2=[
  'freshness-installation','routing-renewal','operator-submission','result-verification',
] as const;
export type TechnicalE2eCombinedStepV2=typeof technicalE2eCombinedStepsV2[number];

export interface TechnicalE2eCombinedPacketV2 {
  schemaVersion:'14B.technical-e2e-combined-packet.6'|'14B.technical-e2e-combined-packet.7';
  approvalId:string;issuedAt:number;expiresAt:number;
  serviceWindow:{deadline:number;rateExpiry:number;rateId:string};
  timing:{maximumServiceWindowSeconds:57600;minimumApplyRemainingSeconds:28800;
    minimumWriteRemainingSeconds:1800};
  sourceInventoryHash:string;
  deploymentPacket:unknown;
  freshnessInstallation:
    |{mode:'active-launch-binding-renewal-with-capsule-adoption';diagnosticEvidenceHash:string;
      completedChainHash:string;capsuleAdoptionHash:string}
    |{mode:'active-launch-binding-renewal-with-fresh-capsule';diagnosticEvidenceHash:string;
      preflightEvidenceHash:string;completedChainHash:string;capsulePlan:AdaptiveReleaseAuxiliaryPlan;
      capsulePlanHash:string;capsulePayloadHash:string;capsuleIdentityHash:string}
    |{mode:'completed-active-launch-binding-adoption';diagnosticEvidenceHash:string;
      completedChainHash:string;priorPacketHash:string;groupCompletionHash:string;
      launchCompletionHash:string;capsuleReceiptHash:string}
    |{mode:'reconciled-active-launch-binding-adoption';diagnosticEvidenceHash:string;
      completedChainHash:string;priorPacketHash:string;freshnessIntentHash:string;
      launchCompletionHash:string;launchCompletionEvidenceHash:string;capsuleReceiptHash:string};
  routingRenewal:{beforeDigest:string;afterDigest:string;changedPaths:readonly string[]};
  routingAdoption?:{mode:'completed-routing-no-write-adoption';priorPacketHash:string;
    priorCombinedJournal:string;priorOperatorJournal:string;freshnessAckHash:string;
    routingAckHash:string;operatorIntentHash:string;operatorJournalAbsenceHash:string};
  operatorAdoption?:{mode:'completed-register-prefix-no-write-adoption';priorPacket:string;priorPacketHash:string;
    priorCombinedJournal:string;priorOperatorJournal:string;combinedOperatorIntentHash:string;
    registerIntentHash:string;registerAckHash:string;reconciliationEvidence:string;reconciliationEvidenceHash:string};
  operator:{plan:unknown;planHash:string;cost:unknown;deploymentEvidence:unknown};
  limits:{maximumCloudFormationWrites:0|3;maximumCapsulePublications:0|1;
    maximumRoutingRenewalWrites:0|1;maximumOperatorMutationCalls:3|4;
    maximumParentReservedMicroUsd:832440;maximumAdaptiveReservedMicroUsd:167000;
    combinedReservedMicroUsd:999440;workflowStarts:1;automaticRetries:false};
  monitoring:{maximumWorkers:2;maximumTelemetryPerWorker:8;
    emergencyStopRequired:true;dissertationEvidence:false};
  directories:{combinedJournal:string;operatorJournal:string};
}

export interface TechnicalE2eCombinedJournalV2 {
  readonly packetHash:string;
  status(step:TechnicalE2eCombinedStepV2):Promise<'absent'|'pending'|'verified'>;
  claim(step:TechnicalE2eCombinedStepV2,now:number):Promise<void>;
  acknowledge(step:TechnicalE2eCombinedStepV2,now:number,evidenceHash:string):Promise<void>;
  evidence(step:TechnicalE2eCombinedStepV2):Promise<string|undefined>;
}

export interface TechnicalE2eCombinedPortsV2 {
  /** One complete read-only gate before the first mutation. */
  preflight(packet:TechnicalE2eCombinedPacketV2):Promise<void>;
  mutate(packet:TechnicalE2eCombinedPacketV2,step:Exclude<TechnicalE2eCombinedStepV2,'result-verification'>):Promise<void>;
  verify(packet:TechnicalE2eCombinedPacketV2,step:TechnicalE2eCombinedStepV2):Promise<string>;
}

const digest=(value:unknown)=>{
  assert.equal(typeof value,'string');
  assert.match(value as string,/^sha256:[a-f0-9]{64}$/);
};

export function inspectTechnicalE2eCombinedPacketV2(raw:TechnicalE2eCombinedPacketV2,now:number){
  const p=structuredClone(raw);
  assert(['14B.technical-e2e-combined-packet.6','14B.technical-e2e-combined-packet.7'].includes(p.schemaVersion));
  assert.match(p.approvalId,/^ADAPTIVE-TECHNICAL-E2E-[0-9]{14}$/);
  assert(Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt));
  assert(p.expiresAt>p.issuedAt&&p.expiresAt-p.issuedAt<=57600);
  assert(Number.isSafeInteger(now)&&now>=p.issuedAt&&now<p.expiresAt);
  assert(Number.isSafeInteger(p.serviceWindow.deadline)&&p.serviceWindow.deadline>now);
  assert.deepEqual(p.timing,{maximumServiceWindowSeconds:57600,minimumApplyRemainingSeconds:28800,
    minimumWriteRemainingSeconds:1800});
  assert(p.serviceWindow.deadline-p.issuedAt<=p.timing.maximumServiceWindowSeconds);
  assert(Number.isSafeInteger(p.serviceWindow.rateExpiry));
  assert(p.serviceWindow.rateExpiry>=p.serviceWindow.deadline
    &&p.serviceWindow.rateExpiry-p.serviceWindow.deadline<=3600);
  assert.match(p.serviceWindow.rateId,/^[A-Za-z0-9._-]{1,128}$/);
  digest(p.sourceInventoryHash);digest(p.routingRenewal.beforeDigest);
  digest(p.routingRenewal.afterDigest);digest(p.operator.planHash);
  assert.equal(p.freshnessInstallation.diagnosticEvidenceHash,
    'sha256:cc9351c9ca70e283214a91132454c4991037bd482b07061d2d16093787c44e12');
  assert(['active-launch-binding-renewal-with-capsule-adoption','active-launch-binding-renewal-with-fresh-capsule','completed-active-launch-binding-adoption',
    'reconciled-active-launch-binding-adoption']
    .includes(p.freshnessInstallation.mode),'unknown freshness installation mode');
  digest(p.freshnessInstallation.completedChainHash);
  const deployment:any=p.deploymentPacket;assert.deepEqual(deployment?.run?.phases,['launch-binding']);
  assert.equal(deployment?.run?.manifest?.maximumCloudFormationWrites,3);
  assert.equal(deployment?.pins?.binding?.controller?.deadline,p.serviceWindow.deadline,'launch plan deadline differs from service window');
  assert.equal(deployment?.milestones?.parentRegistration?.deadline,p.serviceWindow.deadline,'parent deadline differs from service window');
  assert.equal(deployment?.milestones?.specification?.deadline,p.serviceWindow.deadline,'specification deadline differs from service window');
  assert.equal(deployment?.milestones?.budget?.deadline,p.serviceWindow.deadline,'budget deadline differs from service window');
  assert.equal(contentHash(Buffer.from(JSON.stringify(deployment?.pins?.binding?.activeBaseline))),p.freshnessInstallation.completedChainHash);
  const auxiliaryAdoptions=deployment?.run?.auxiliaryAdoptions??{};
  if(p.freshnessInstallation.mode==='active-launch-binding-renewal-with-capsule-adoption'){
    digest(p.freshnessInstallation.capsuleAdoptionHash);
    assert.deepEqual(Object.keys(auxiliaryAdoptions).sort(),['launch-capsule','scientific-launch-plan','scientific-upstream-routing']);
    assert.equal(contentHash(Buffer.from(JSON.stringify(auxiliaryAdoptions['launch-capsule']))),
      p.freshnessInstallation.capsuleAdoptionHash);
    assert.equal(p.limits.maximumCapsulePublications,0);
  }else if(p.freshnessInstallation.mode==='active-launch-binding-renewal-with-fresh-capsule'){
    const fresh=p.freshnessInstallation,plan=fresh.capsulePlan;
    digest(fresh.preflightEvidenceHash);digest(fresh.capsulePlanHash);digest(fresh.capsulePayloadHash);digest(fresh.capsuleIdentityHash);
    assert.deepEqual(Object.keys(auxiliaryAdoptions).sort(),['scientific-launch-plan','scientific-upstream-routing']);
    assert.deepEqual(Object.keys(plan).sort(),['schemaVersion','kind','approvalId','afterPhase','predecessorReceiptHash','payloadHash','identityHash','issuedAt','expiresAt'].sort());
    assert.equal(plan.schemaVersion,'14B.adaptive-release-auxiliary.1');assert.equal(plan.kind,'launch-capsule');assert.equal(plan.afterPhase,'controller-binding');
    assert.equal(plan.approvalId,p.approvalId);assert.equal(plan.issuedAt,p.issuedAt);assert.equal(plan.expiresAt,p.expiresAt);
    assert.equal(plan.predecessorReceiptHash,releaseHash(deployment?.run?.historicalDependencies?.['controller-binding']?.completion));
    assert.equal(plan.payloadHash,fresh.capsulePayloadHash);assert.equal(plan.identityHash,fresh.capsuleIdentityHash);
    assert.equal(releaseHash(plan),fresh.capsulePlanHash);assert.equal(p.limits.maximumCapsulePublications,1);
  }else if(p.freshnessInstallation.mode==='completed-active-launch-binding-adoption'){
    const adopted=p.freshnessInstallation;
    for(const value of [adopted.priorPacketHash,adopted.groupCompletionHash,adopted.launchCompletionHash,adopted.capsuleReceiptHash])digest(value);
    assert.equal(p.limits.maximumCloudFormationWrites,0);assert.equal(p.limits.maximumCapsulePublications,0);
  }else{
    const adopted=p.freshnessInstallation;
    for(const value of [adopted.priorPacketHash,adopted.freshnessIntentHash,adopted.launchCompletionHash,
      adopted.launchCompletionEvidenceHash,adopted.capsuleReceiptHash])digest(value);
    assert.equal(p.limits.maximumCloudFormationWrites,0);assert.equal(p.limits.maximumCapsulePublications,0);
  }
  assert.notEqual(p.routingRenewal.beforeDigest,p.routingRenewal.afterDigest);
  if(p.schemaVersion==='14B.technical-e2e-combined-packet.7'){
    const adoption=p.routingAdoption;assert(adoption,'v7 routing adoption required');assert.equal(adoption.mode,'completed-routing-no-write-adoption');
    for(const key of ['priorPacketHash','freshnessAckHash','routingAckHash','operatorIntentHash','operatorJournalAbsenceHash'] as const)digest(adoption[key]);
    for(const path of [adoption.priorCombinedJournal,adoption.priorOperatorJournal])assert.match(path,/^artifacts\/pre-pilot\/[a-z0-9-]+\/(?:combined-journal|operator-journal)$/);
    assert.equal(adoption.priorCombinedJournal.replace(/combined-journal$/,'operator-journal'),adoption.priorOperatorJournal);
    assert.notEqual(adoption.priorCombinedJournal,p.directories.combinedJournal);assert.equal(p.limits.maximumRoutingRenewalWrites,0);
  }else {assert.equal(p.routingAdoption,undefined);assert.equal(p.limits.maximumRoutingRenewalWrites,1);}
  if(p.operatorAdoption){
    const adoption=p.operatorAdoption;assert.equal(adoption.mode,'completed-register-prefix-no-write-adoption');
    for(const key of ['priorPacketHash','combinedOperatorIntentHash','registerIntentHash','registerAckHash','reconciliationEvidenceHash'] as const)digest(adoption[key]);
    assert.match(adoption.priorPacket,/^artifacts\/pre-pilot\/[a-z0-9-]+\/packet\.json$/);
    assert.match(adoption.priorCombinedJournal,/^artifacts\/pre-pilot\/[a-z0-9-]+\/combined-journal$/);
    assert.match(adoption.priorOperatorJournal,/^artifacts\/pre-pilot\/[a-z0-9-]+\/operator-journal$/);
    assert.match(adoption.reconciliationEvidence,/^artifacts\/pre-pilot\/[a-z0-9-]+\/evidence\.json$/);
    assert.equal(p.directories.operatorJournal,adoption.priorOperatorJournal);
    assert.equal(p.limits.maximumOperatorMutationCalls,3);
  }else assert.equal(p.limits.maximumOperatorMutationCalls,4);
  assert.deepEqual(p.limits,{maximumCloudFormationWrites:p.limits.maximumCloudFormationWrites,maximumCapsulePublications:p.limits.maximumCapsulePublications,
    maximumRoutingRenewalWrites:p.routingAdoption?0:1,maximumOperatorMutationCalls:p.operatorAdoption?3:4,
    maximumParentReservedMicroUsd:832440,maximumAdaptiveReservedMicroUsd:167000,
    combinedReservedMicroUsd:999440,workflowStarts:1,automaticRetries:false});
  assert.deepEqual(p.monitoring,{maximumWorkers:2,maximumTelemetryPerWorker:8,
    emergencyStopRequired:true,dissertationEvidence:false});
  assert.equal(p.limits.maximumParentReservedMicroUsd+p.limits.maximumAdaptiveReservedMicroUsd,
    p.limits.combinedReservedMicroUsd);
  assert.match(p.directories.combinedJournal,/^artifacts\/pre-pilot\/[a-z0-9-]+\/combined-journal$/);
  assert.match(p.directories.operatorJournal,/^artifacts\/pre-pilot\/[a-z0-9-]+\/operator-journal$/);
  return {packet:p,packetHash:contentHash(Buffer.from(JSON.stringify(p)+'\n'))};
}

export function assertTechnicalE2eStartWindowV2(packet:TechnicalE2eCombinedPacketV2,now:number){
  assert(Number.isSafeInteger(now)&&now>=packet.issuedAt);
  const remaining=packet.serviceWindow.deadline-now;
  assert(remaining>=packet.timing.minimumApplyRemainingSeconds,
    `technical E2E requires ${packet.timing.minimumApplyRemainingSeconds}s remaining; observed ${remaining}s`);
  return {remainingSeconds:remaining,minimumRequiredSeconds:packet.timing.minimumApplyRemainingSeconds};
}

export function assertTechnicalE2eWriteWindowV2(packet:TechnicalE2eCombinedPacketV2,now:number,operation:string){
  assert(typeof operation==='string'&&operation.length>0);
  const remaining=packet.serviceWindow.deadline-now;
  assert(remaining>=packet.timing.minimumWriteRemainingSeconds,
    `technical E2E write window exhausted before ${operation}: ${remaining}s remaining`);
  return remaining;
}

/**
 * Single fail-closed state machine for deployment, conditional routing renewal,
 * four bounded operator mutations and result verification. A pending intent is
 * never replayed: read-only reconciliation must acknowledge it separately.
 */
export async function executeTechnicalE2eCombinedV2(
  raw:TechnicalE2eCombinedPacketV2,approvedPacketHash:string,
  journal:TechnicalE2eCombinedJournalV2,ports:TechnicalE2eCombinedPortsV2,
  clock=()=>Math.floor(Date.now()/1000),
){
  const inspected=inspectTechnicalE2eCombinedPacketV2(raw,clock());
  assert.equal(approvedPacketHash,inspected.packetHash,'exact combined packet approval required');
  assert.equal(journal.packetHash,inspected.packetHash,'combined journal packet mismatch');
  assertTechnicalE2eStartWindowV2(inspected.packet,clock());
  let gap=false;
  for(const step of technicalE2eCombinedStepsV2){
    const status=await journal.status(step);
    if(status==='pending')throw Error(`combined reconciliation required: ${step}`);
    if(status==='absent')gap=true;
    else if(status!=='verified'||gap)throw Error('non-prefix combined journal');
  }
  await ports.preflight(structuredClone(inspected.packet));
  for(const step of technicalE2eCombinedStepsV2){
    const status=await journal.status(step);
    if(status==='verified'){
      const observed=await ports.verify(structuredClone(inspected.packet),step);
      digest(observed);assert.equal(observed,await journal.evidence(step));continue;
    }
    inspectTechnicalE2eCombinedPacketV2(inspected.packet,clock());
    await journal.claim(step,clock());
    if(step!=='result-verification')await ports.mutate(structuredClone(inspected.packet),step);
    const evidenceHash=await ports.verify(structuredClone(inspected.packet),step);digest(evidenceHash);
    await journal.acknowledge(step,clock(),evidenceHash);
  }
  return {status:'PASS_TECHNICAL_E2E',packetHash:inspected.packetHash,
    dissertationEvidence:false as const,automaticRetries:false as const};
}
