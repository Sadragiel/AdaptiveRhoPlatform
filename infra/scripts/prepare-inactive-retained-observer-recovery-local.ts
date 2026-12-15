/** LOCAL ONLY. Renews the four-phase recovery after the retained observer
 * repair and adopts the already-published capsule without another AWS write. */
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {materializeAdaptiveHistoricalClosure} from './support/adaptive-release-historical-input-materializer.js';
import {buildLaunchBindingCapsuleInstallationBoundary,launchBindingCapsuleInstallationInputs,launchBindingCapsuleInstallationReadbacks} from './support/adaptive-launch-binding-capsule-installation.js';

const root=resolve(__dirname,'../..'),priorArg='artifacts/pre-pilot/adaptive-inactive-retained-lambda-post-repair-proposal-83a88b02-13d2-4168-af2c-5414ce8de4e4/packet.json',
 priorHash='sha256:ef3df2d50d1f9e3c180bc4ae5e2f927ce06e6c77fb8edbc5906aa7a0dac863e1',
 priorLive='artifacts/pre-pilot/adaptive-release-live-adaptive-inactive-retained-lambda-post-repair-recovery-20261002112008',
 blockerArg='artifacts/pre-pilot/adaptive-inactive-retained-lambda-post-repair-recovery-blocker-20261002/evidence.json',
 blockerHash='sha256:1f4dc0e35dd8f784ad47164ad0fce1a2e3c98722f3e1cd3416ad2260aaa9c746',
 budgetArg='artifacts/step14b/budget-readiness-70aa726a-e2a4-488a-bb6e-03dc79858e42/evidence.json',
 budgetHash='sha256:0d0f9a3a9f232bcb4ba33b67f91b56097e2297edd80bb9523428374599d199d2',
 expectedSourceInventoryHash='sha256:4c2c98028630c2e5d03f13ead7a455804006e35b4bf3e8e081bfae50467bd84b';
const absolute=(path:string)=>join(root,path),read=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8')),
 hashFile=(path:string)=>contentHash(readFileSync(absolute(path))),canonical=(value:unknown)=>JSON.stringify(value),now=Math.floor(Date.now()/1000);
assert.equal(hashFile(priorArg),priorHash);assert.equal(hashFile(blockerArg),blockerHash);assert.equal(hashFile(budgetArg),budgetHash);
const prior=read(priorArg) as AdaptiveReleaseExecutionPacket;validateAdaptiveReleaseExecutionPacket(prior);
assert(now<prior.milestones.specification.deadline,'published capsule service window expired');
const blocker=read(blockerArg);assert.equal(blocker.durableState.launchBindingPlanCreated,false);assert.equal(blocker.durableState.cloudFormationWrites,0);
assert.equal(blocker.durableState.auxiliaryWrites,1);assert.equal(blocker.failure.location,'infra/scripts/support/adaptive-release-live-observer.ts:15');
const budget=read(budgetArg),updated=budget.budgets.map((item:any)=>Math.floor(Date.parse(item.lastUpdatedTime)/1000));
assert(updated.every((value:number)=>value<=now&&now-value<=48*3600),'48-hour deployment exception expired');
assert(prior.milestones.specification.deadline<Math.min(...updated)+48*3600,'Budget exception cannot cover existing service window');
const journal=priorLive+'/journal',capsulePlan=read(journal+'/auxiliary-launch-capsule--plan.json'),capsuleReceipt=read(journal+'/auxiliary-launch-capsule--complete.json');
assert.equal(capsulePlan.payloadHash,blocker.durableState.launchCapsulePayloadHash);assert.equal(capsuleReceipt.planHash,blocker.durableState.launchCapsulePlanHash);
assert.equal(capsuleReceipt.identityHash,blocker.durableState.launchCapsuleIdentityHash);assert(now<capsulePlan.expiresAt,'published capsule expired');
const existingAuxiliaryAdoptions=structuredClone(prior.run.auxiliaryAdoptions as any);delete existingAuxiliaryAdoptions['launch-capsule'];
const boundary=buildLaunchBindingCapsuleInstallationBoundary({historicalDependencies:prior.run.historicalDependencies!,existingAuxiliaryAdoptions,
 capsulePlan,capsuleReceipt,expectedCapsulePayloadHash:blocker.durableState.launchCapsulePayloadHash,
 expectedCapsulePlanHash:blocker.durableState.launchCapsulePlanHash});
const packet=structuredClone(prior),approvalId='ADAPTIVE-INACTIVE-RETAINED-LAMBDA-OBSERVER-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 expiresAt=Math.min(capsulePlan.expiresAt,now+10800),live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`;
assert(expiresAt>now);packet.directories={journal:live+'/journal',inputs:live+'/inputs',evidence:live+'/evidence'};
packet.run.phases=boundary.phases;packet.run.externalDependencies=boundary.externalDependencies;packet.run.historicalDependencies=boundary.historicalDependencies;
packet.run.auxiliaryAdoptions=boundary.auxiliaryAdoptions;delete packet.run.inProgressAdoptions;
packet.run.group={...packet.run.group,approvalId,issuedAt:now,expiresAt};
const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,hashFile(path)]));
assert.equal(releaseHash(sourceInventory),expectedSourceInventoryHash,'observer-repair source inventory changed');
packet.run.manifest={...packet.run.manifest,phases:boundary.phases,maximumCloudFormationWrites:12,sourceInventoryHash:expectedSourceInventoryHash};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;validateAdaptiveReleaseExecutionPacket(packet);
const closure=materializeAdaptiveHistoricalClosure({account:packet.account,historicalDependencies:boundary.historicalDependencies,
 externalDependencies:boundary.externalDependencies,inputPhases:launchBindingCapsuleInstallationInputs,readbackPhases:launchBindingCapsuleInstallationReadbacks,
 sourceInputDirectory:absolute(priorLive+'/inputs'),sourceEvidenceDirectory:absolute(priorLive+'/evidence'),
 targetInputDirectory:absolute(packet.directories.inputs),targetEvidenceDirectory:absolute(packet.directories.evidence)});
const packetRaw=canonical(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw)),out=join(root,'artifacts/pre-pilot','adaptive-inactive-retained-lambda-observer-recovery-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'packet.json'),packetRaw,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-inactive-retained-lambda-observer-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),
 approvalId,manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,blockerEvidence:blockerArg,blockerEvidenceHash:blockerHash,
 budgetEvidence:budgetArg,budgetEvidenceHash:budgetHash,deploymentBudgetMaximumAgeSeconds:48*3600,runtimeBudgetExceptionAuthorized:false,
 closure,serviceDeadline:new Date(packet.milestones.specification.deadline*1000).toISOString(),approvalExpiresAt:new Date(expiresAt*1000).toISOString(),
 supersedesPacket:priorHash,adoptedCapsule:{payloadHash:capsulePlan.payloadHash,planHash:capsuleReceipt.planHash,identityHash:capsulePlan.identityHash},
 effects:{phases:boundary.phases,maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,launchCapsule:'exact-no-write-adoption',
  scientificLaunchPlan:'exact-no-write-adoption',scientificUpstreamRouting:'exact-no-write-adoption',fundingWrites:0,workloadStarts:0,
  workflowStarts:0,manualLambdaInvocations:0,automaticRetries:false},awsCalls:0,awsWrites:0,requiresExplicitUserApproval:true};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_INACTIVE_RETAINED_LAMBDA_OBSERVER_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),
 approvalId,sourceInventoryHash:expectedSourceInventoryHash,sourceInventoryEntries:sources.length,manifestHash,packetHash,
 serviceDeadline:proposal.serviceDeadline,approvalExpiresAt:proposal.approvalExpiresAt,maximumCloudFormationWrites:12,maximumAuxiliaryWrites:0,awsCalls:0,awsWrites:0},null,2));
