/** LOCAL ONLY. Supersedes a stopped companion transaction without editing its
 * journal, evidence, packet, completion receipts or CloudFormation change set. */
import assert from 'node:assert/strict';
import {constants,copyFileSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases,releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseApprovalManifest} from '../../lib/adaptive-release-approval.js';
import {inspectScientificBudgetEvidenceV2} from '../../lib/scientific-budget-evidence-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './adaptive-release-source-inventory.js';
import {AdaptiveReleaseEvidenceJournal} from './adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';

assert.equal(process.argv.length,4,'usage: <prior-continuation-proposal-directory> <budget-readiness-directory>');
const root=resolve(__dirname,'../../..'),priorArg=process.argv[2],budgetArg=process.argv[3];
assert.match(priorArg,/^adaptive-release-continuation-proposal-[a-f0-9-]{36}$/);
assert.match(budgetArg,/^budget-readiness-[a-f0-9-]{36}$/);
const priorDirectory=join(root,'artifacts/pre-pilot',priorArg),read=(p:string)=>JSON.parse(readFileSync(p,'utf8')),
 prior=read(join(priorDirectory,'packet.json')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);
assert.equal(prior.run.group.approvalId,'ADAPTIVE-GROUPED-CUTOVER-20260924191156');

const oldLive=join(root,prior.directories.journal,'..'),validator=read(join(oldLive,'journal/validator--complete.json')),
 finalizer=read(join(oldLive,'journal/finalizer--complete.json')),validatorPlan=read(join(oldLive,'journal/validator--plan.json')),
 finalizerPlan=read(join(oldLive,'journal/finalizer--plan.json'));
assert.equal(releaseHash(validatorPlan),validator.planHash);assert.equal(releaseHash(finalizerPlan),finalizer.planHash);
assert.equal(finalizerPlan.dependencyReceipts.validator,releaseHash(validator));
assert.equal(finalizer.stackStatus,'UPDATE_COMPLETE');assert.equal(finalizer.activeResourcesAbsent,true);
for(const key of ['templateHash','otherStackHash','planHash','qualifiedReadbackHash','retainedResourceReadbackHash'])
 assert.match(finalizer[key],/^sha256:[a-f0-9]{64}$/);
const disabled=(prior.run.externalDependencies as any)['disabled-hosts'];assert.equal(disabled?.phase,'disabled-hosts');
const finalizerExternal={schemaVersion:'14B.external-release-dependency.1' as const,phase:'finalizer' as const,
 installedTemplateHash:finalizer.templateHash,
 readbackHash:releaseHash({qualifiedReadbackHash:finalizer.qualifiedReadbackHash,retainedResourceReadbackHash:finalizer.retainedResourceReadbackHash}),
 approvalEvidenceHash:finalizer.planHash};
const historicalDependencies={
 validator:{schemaVersion:'14B.historical-release-dependency.1' as const,phase:'validator' as const,plan:validatorPlan,completion:validator},
 finalizer:{schemaVersion:'14B.historical-release-dependency.1' as const,phase:'finalizer' as const,plan:finalizerPlan,completion:finalizer},
};
const oldInputs=new AdaptiveReleaseInputStore(join(oldLive,'inputs')),oldEvidence=new AdaptiveReleaseEvidenceJournal(join(oldLive,'evidence'));
for(const [phase,value] of Object.entries(historicalDependencies) as any){oldInputs.load(phase,value.plan.inputHash,prior.account);oldEvidence.loadPhaseReadback(phase,value.completion,prior.account);}
const phases:ReleasePhase[]=adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf('companion'));
assert.deepEqual(phases,['companion','registered-upstream-hosts','upstream-workflows','upstream-iam','controller-binding','launch-binding','execution-cutover','parent-cutover','upstream-activation']);

const now=Math.floor(Date.now()/1000),deadline=now+10800,expiresAt=now+14400,
 approvalId='ADAPTIVE-COMPANION-STATIC-VERSION-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 liveDirectory=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,
 packet=structuredClone(prior) as AdaptiveReleaseExecutionPacket;
const budgetDirectory=join(root,'artifacts/step14b',budgetArg),budgetComplete=read(join(budgetDirectory,'complete.json')),
 accountBudget=read(join(budgetDirectory,'AdaptiveRhoPlatform-Monthly-20USD.json')),
 devBudget=read(join(budgetDirectory,'adaptive-rho-dev-monthly-5usd.json')),
 observedAt=Math.floor(Date.parse(budgetComplete.observedAt)/1000),
 accountReview=inspectScientificBudgetEvidenceV2(accountBudget,'account',now,43200),
 devReview=inspectScientificBudgetEvidenceV2(devBudget,'dev',now,43200);
assert.equal(budgetComplete.readOnly,true);assert.equal(budgetComplete.launchAuthorized,false);
assert(now-observedAt<43200,'budget evidence expired');
assert(accountReview.actualMicroUsd<accountReview.limitMicroUsd,'account budget already exhausted');
assert(devReview.actualMicroUsd+832440+167000<=devReview.limitMicroUsd,'dev budget cannot cover retained and technical reservations');
assert(deadline<observedAt+43200,'budget evidence cannot cover recovery deadline');
packet.directories={journal:liveDirectory+'/journal',inputs:liveDirectory+'/inputs',evidence:liveDirectory+'/evidence'};
packet.pins.binding.controller.deadline=deadline;packet.milestones.parentRegistration.deadline=deadline;
packet.milestones.specification.deadline=deadline;packet.milestones.budget.deadline=deadline;packet.milestones.budget.windowStart=now;
(packet.milestones.parentRegistration.rates as any).validUntilEpochSeconds=expiresAt+3600;
packet.milestones.budget.rates.validUntilEpochSeconds=expiresAt+3600;
packet.milestones.financialEvidenceRaw=JSON.stringify({schemaVersion:'14B.adaptive-financial-evidence.1',observedAt,account:accountBudget,dev:devBudget});
packet.milestones.financial={observedAt,expiresAt:observedAt+43200,observedAccountCostMicroUsd:accountReview.actualMicroUsd,
 parentReservedMicroUsd:832440,maximumAdditionalMicroUsd:167000};

const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,contentHash(readFileSync(join(root,path)))]));
const manifest:AdaptiveReleaseApprovalManifest={...structuredClone(prior.run.manifest),phases,
 sourceInventoryHash:releaseHash(sourceInventory),staticInputHash:'sha256:'+'0'.repeat(64),maximumCloudFormationWrites:phases.length*3};
const group={schemaVersion:'14B.adaptive-release-group.1' as const,approvalId,issuedAt:now,expiresAt,
 approvedInventoryHash:'sha256:'+'0'.repeat(64),initialStackHashes:{
  'AdaptiveRhoPlatform-dev-ExecutionPlane':finalizer.templateHash,
  'AdaptiveRhoPlatform-dev-ControlPlane':finalizer.otherStackHash}};
packet.run={...packet.run,phases,externalDependencies:{'disabled-hosts':disabled,finalizer:finalizerExternal},historicalDependencies,manifest,group};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));
const manifestHash=releaseHash(packet.run.manifest);packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;
validateAdaptiveReleaseExecutionPacket(packet);

const out=join(root,'artifacts/pre-pilot','adaptive-release-companion-recovery-proposal-'+randomUUID());mkdirSync(out,{recursive:true});
const newLive=join(root,liveDirectory),newInputs=join(newLive,'inputs'),newEvidence=join(newLive,'evidence');mkdirSync(newInputs,{recursive:true});mkdirSync(newEvidence,{recursive:true});
for(const [phase,value] of Object.entries(historicalDependencies) as any){
 const inputName=`${phase}-${value.plan.inputHash.slice(7)}.json`;copyFileSync(join(oldLive,'inputs',inputName),join(newInputs,inputName),constants.COPYFILE_EXCL);
 const evidenceNames=readdirSync(join(oldLive,'evidence')).filter(name=>name.startsWith(`${phase}-readback-`)&&name.endsWith('.json'));
 assert(evidenceNames.length>0);for(const name of evidenceNames)copyFileSync(join(oldLive,'evidence',name),join(newEvidence,name),constants.COPYFILE_EXCL);
}
const copiedInputs=new AdaptiveReleaseInputStore(newInputs),copiedEvidence=new AdaptiveReleaseEvidenceJournal(newEvidence);
for(const [phase,value] of Object.entries(historicalDependencies) as any){copiedInputs.load(phase,value.plan.inputHash,prior.account);copiedEvidence.loadPhaseReadback(phase,value.completion,prior.account);}
const canonical=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(canonical));
writeFileSync(join(out,'packet.json'),canonical,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-release-companion-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,
 manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,priorApprovalId:prior.run.group.approvalId,
 priorChangeSet:'step14b-companion-a6b3fae79545cc5c6a742ef288b3659c',priorChangeSetExecutable:false,
 externalDependencies:packet.run.externalDependencies,historicalDependencies:packet.run.historicalDependencies,
 deadline:new Date(deadline*1000).toISOString(),approvalExpiresAt:new Date(expiresAt*1000).toISOString(),
 budgetEvidence:`artifacts/step14b/${budgetArg}`,
 effects:{cloudFormationPhases:phases.length,maximumCloudFormationWrites:phases.length*3,auxiliaryWrites:3,maximumAwsWrites:phases.length*3+3,
  scheduledWatchdogInvocations:true,fundingWrites:0,workloadStarts:0,manualLambdaInvocations:0,automaticRetries:false,deletions:0},
 requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_COMPANION_STATIC_VERSION_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),
 approvalId,manifestHash,packetHash,sourceInventoryHash:packet.run.manifest.sourceInventoryHash,deadline:proposal.deadline,
 approvalExpiresAt:proposal.approvalExpiresAt,maximumAwsWrites:proposal.effects.maximumAwsWrites,awsCalls:0,awsWrites:0},null,2));
