/** LOCAL ONLY. Renews authority for an AVAILABLE upstream-IAM change set while
 * adopting its exact expired publication/create receipts. It performs no AWS
 * call and never edits the source transaction or its artifacts. */
import assert from 'node:assert/strict';
import {constants,copyFileSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases,releaseHash,validateReleaseInProgressAdoption,type ReleaseInProgressAdoption,type ReleasePhase,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseApprovalManifest} from '../../lib/adaptive-release-approval.js';
import {inspectScientificBudgetEvidenceV2} from '../../lib/scientific-budget-evidence-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './adaptive-release-source-inventory.js';
import {AdaptiveReleaseEvidenceJournal} from './adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';

assert.equal(process.argv.length,5,'usage: <prior-proposal-directory> <permission-evidence.json> <budget-readiness-directory>');
const [priorArg,permissionArg,budgetArg]=process.argv.slice(2);
assert.match(priorArg,/^adaptive-release-registered-hosts-recovery-proposal-[a-f0-9-]{36}$/);
assert.match(permissionArg,/^adaptive-release-permissions-[a-f0-9-]{36}\/evidence\.json$/);
assert.match(budgetArg,/^budget-readiness-[a-f0-9-]{36}$/);
const root=resolve(__dirname,'../../..'),read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),
 priorDirectory=join(root,'artifacts/pre-pilot',priorArg),prior=read(join(priorDirectory,'packet.json')) as AdaptiveReleaseExecutionPacket;
validateAdaptiveReleaseExecutionPacket(prior);assert.equal(prior.run.group.approvalId,'ADAPTIVE-REGISTERED-UPSTREAM-HOSTS-RECOVERY-20260925121657');

const oldLive=join(root,prior.directories.journal,'..'),oldJournal=join(oldLive,'journal');
function journal(phase:ReleasePhase,kind:string){return read(join(oldJournal,`${phase}--${kind}.json`));}
const oldPlan=journal('upstream-iam','plan') as ReleaseTransactionPlan,publicationIntent=journal('upstream-iam','publish-template-intent'),
 publicationAck=journal('upstream-iam','publish-template-ack'),createChangeSetIntent=journal('upstream-iam','create-change-set-intent'),
 createChangeSetAck=journal('upstream-iam','create-change-set-ack');
assert.equal(releaseHash(oldPlan),'sha256:cd6fbc9aee47f988815aedda8c86a5a45a5823499e025944751fd502d423dde4');

const completed=(phase:'registered-upstream-hosts'|'upstream-workflows')=>({plan:journal(phase,'plan') as ReleaseTransactionPlan,completion:journal(phase,'complete')}),
 registered=completed('registered-upstream-hosts'),workflows=completed('upstream-workflows');
for(const value of [registered,workflows]){assert.equal(releaseHash(value.plan),value.completion.planHash);assert.equal(value.plan.templateHash,value.completion.templateHash);
 assert.equal(value.plan.otherStackHash,value.completion.otherStackHash);assert.equal(value.completion.stackStatus,'UPDATE_COMPLETE');assert.equal(value.completion.activeResourcesAbsent,true);}
const compact=(phase:'upstream-workflows',value:typeof workflows)=>({schemaVersion:'14B.external-release-dependency.1' as const,phase,
 installedTemplateHash:value.completion.templateHash,readbackHash:releaseHash({qualifiedReadbackHash:value.completion.qualifiedReadbackHash,
  retainedResourceReadbackHash:value.completion.retainedResourceReadbackHash}),approvalEvidenceHash:value.completion.planHash});
const workflowsExternal=compact('upstream-workflows',workflows),disabled=(prior.run.externalDependencies as any)['disabled-hosts'];assert.equal(disabled?.phase,'disabled-hosts');
const companion=(prior.run.externalDependencies as any).companion;assert.equal(companion?.phase,'companion');
const historicalDependencies:any={...structuredClone(prior.run.historicalDependencies),
 'registered-upstream-hosts':{schemaVersion:'14B.historical-release-dependency.1',phase:'registered-upstream-hosts',plan:registered.plan,completion:registered.completion,
  adoptedDependencies:{companion:structuredClone(companion)}},
 'upstream-workflows':{schemaVersion:'14B.historical-release-dependency.1',phase:'upstream-workflows',plan:workflows.plan,completion:workflows.completion}};
assert.deepEqual(Object.keys(historicalDependencies).sort(),['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows'].sort());
assert.equal(registered.plan.dependencyReceipts.companion,releaseHash(companion));assert.equal(workflows.plan.dependencyReceipts['registered-upstream-hosts'],releaseHash(registered.completion));

const permission=read(join(root,'artifacts/step14b',permissionArg));assert.equal(permission.schemaVersion,'14B.adaptive-release-permission-evidence.1');
assert.equal(permission.region,'us-east-1');assert.equal(permission.readOnly,true);assert.match(permission.permissionReadbackHash,/^sha256:[a-f0-9]{64}$/);
const now=Math.floor(Date.now()/1000),deadline=now+10800,expiresAt=now+14400,
 approvalId='ADAPTIVE-UPSTREAM-IAM-ADOPTION-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 liveDirectory=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,packet=structuredClone(prior) as AdaptiveReleaseExecutionPacket;
const budgetDirectory=join(root,'artifacts/step14b',budgetArg),budgetComplete=read(join(budgetDirectory,'complete.json')),
 accountBudget=read(join(budgetDirectory,'AdaptiveRhoPlatform-Monthly-20USD.json')),devBudget=read(join(budgetDirectory,'adaptive-rho-dev-monthly-5usd.json')),
 observedAt=Math.floor(Date.parse(budgetComplete.observedAt)/1000),accountReview=inspectScientificBudgetEvidenceV2(accountBudget,'account',now,43200),
 devReview=inspectScientificBudgetEvidenceV2(devBudget,'dev',now,43200);
assert.equal(budgetComplete.readOnly,true);assert.equal(budgetComplete.launchAuthorized,false);assert(now-observedAt<43200,'budget evidence expired');
assert(accountReview.actualMicroUsd<accountReview.limitMicroUsd);assert(devReview.actualMicroUsd+832440+167000<=devReview.limitMicroUsd);
assert(deadline<observedAt+43200,'budget evidence cannot cover recovery deadline');
packet.directories={journal:liveDirectory+'/journal',inputs:liveDirectory+'/inputs',evidence:liveDirectory+'/evidence'};
packet.pins.binding.controller.deadline=deadline;packet.milestones.parentRegistration.deadline=deadline;packet.milestones.specification.deadline=deadline;
packet.milestones.budget.deadline=deadline;packet.milestones.budget.windowStart=now;
(packet.milestones.parentRegistration.rates as any).validUntilEpochSeconds=expiresAt+3600;packet.milestones.budget.rates.validUntilEpochSeconds=expiresAt+3600;
packet.milestones.financialEvidenceRaw=JSON.stringify({schemaVersion:'14B.adaptive-financial-evidence.1',observedAt,account:accountBudget,dev:devBudget});
packet.milestones.financial={observedAt,expiresAt:observedAt+43200,observedAccountCostMicroUsd:accountReview.actualMicroUsd,
 parentReservedMicroUsd:832440,maximumAdditionalMicroUsd:167000};

const phases:ReleasePhase[]=adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf('upstream-iam')),externalDependencies={'disabled-hosts':disabled,'upstream-workflows':workflowsExternal},
 group={schemaVersion:'14B.adaptive-release-group.1' as const,approvalId,issuedAt:now,expiresAt,approvedInventoryHash:'sha256:'+'0'.repeat(64),initialStackHashes:{
  'AdaptiveRhoPlatform-dev-ExecutionPlane':workflows.completion.templateHash,'AdaptiveRhoPlatform-dev-ControlPlane':workflows.completion.otherStackHash}},
 renewedPlan:ReleaseTransactionPlan={...oldPlan,approvalId,issuedAt:now,expiresAt},pins={priorPlanHash:releaseHash(oldPlan),publicationIntentHash:releaseHash(publicationIntent),
  publicationAckHash:releaseHash(publicationAck),createChangeSetIntentHash:releaseHash(createChangeSetIntent),createChangeSetAckHash:releaseHash(createChangeSetAck),
  changeSetName:'step14b-upstream-iam-'+releaseHash(oldPlan).slice(7,39),changeSetIdentityHash:createChangeSetAck.identityHash},
 adoption:ReleaseInProgressAdoption={schemaVersion:'14B.in-progress-release-adoption.1',phase:'upstream-iam',priorPlan:oldPlan,publicationIntent,publicationAck,
  createChangeSetIntent,createChangeSetAck,pins};
validateReleaseInProgressAdoption(renewedPlan,adoption);
const sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,contentHash(readFileSync(join(root,path)))]));
const manifest:AdaptiveReleaseApprovalManifest={...structuredClone(prior.run.manifest),phases,sourceInventoryHash:releaseHash(sourceInventory),
 staticInputHash:'sha256:'+'0'.repeat(64),permissionReadbackHash:permission.permissionReadbackHash,maximumCloudFormationWrites:phases.length*3};
packet.run={...packet.run,phases,externalDependencies,historicalDependencies,inProgressAdoptions:{'upstream-iam':adoption},manifest,group};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));const manifestHash=releaseHash(packet.run.manifest);
packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;validateAdaptiveReleaseExecutionPacket(packet);

const out=join(root,'artifacts/pre-pilot','adaptive-release-upstream-iam-adoption-proposal-'+randomUUID());mkdirSync(out,{recursive:true});
const newLive=join(root,liveDirectory),newInputs=join(newLive,'inputs'),newEvidence=join(newLive,'evidence');mkdirSync(newInputs,{recursive:true});mkdirSync(newEvidence,{recursive:true});
for(const [phase,value] of Object.entries(historicalDependencies) as any){const inputName=`${phase}-${value.plan.inputHash.slice(7)}.json`;
 copyFileSync(join(oldLive,'inputs',inputName),join(newInputs,inputName),constants.COPYFILE_EXCL);
 const names=readdirSync(join(oldLive,'evidence')).filter(name=>name.startsWith(`${phase}-readback-`)&&name.endsWith('.json'));assert(names.length>0,`missing historical readback for ${phase}`);
 for(const name of names)copyFileSync(join(oldLive,'evidence',name),join(newEvidence,name),constants.COPYFILE_EXCL);}
const adoptedInput=`upstream-iam-${oldPlan.inputHash.slice(7)}.json`;copyFileSync(join(oldLive,'inputs',adoptedInput),join(newInputs,adoptedInput),constants.COPYFILE_EXCL);
const copiedInputs=new AdaptiveReleaseInputStore(newInputs),copiedEvidence=new AdaptiveReleaseEvidenceJournal(newEvidence);
for(const [phase,value] of Object.entries(historicalDependencies) as any){copiedInputs.load(phase,value.plan.inputHash,prior.account);copiedEvidence.loadPhaseReadback(phase,value.completion,prior.account);}
assert.equal(copiedInputs.load('upstream-iam',oldPlan.inputHash,prior.account).account,prior.account);
const canonical=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(canonical));writeFileSync(join(out,'packet.json'),canonical,{flag:'wx'});
const proposal={schemaVersion:'14B.adaptive-release-upstream-iam-adoption-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,manifest:packet.run.manifest,
 manifestHash,packetHash,sourceInventory,priorApprovalId:prior.run.group.approvalId,adoption,externalDependencies,historicalDependencies,
 existingChangeSet:adoption.pins.changeSetName,existingChangeSetMustRemainAvailable:true,repeatedOperations:{publishTemplate:false,createChangeSet:false},
 deadline:new Date(deadline*1000).toISOString(),approvalExpiresAt:new Date(expiresAt*1000).toISOString(),permissionEvidence:`artifacts/step14b/${permissionArg}`,
 budgetEvidence:`artifacts/step14b/${budgetArg}`,effects:{cloudFormationPhases:phases.length,manifestCloudFormationWriteCeiling:phases.length*3,
  adoptionReducesMaximumCloudFormationWritesBy:2,effectiveMaximumCloudFormationWrites:phases.length*3-2,auxiliaryWrites:3,maximumAwsWrites:phases.length*3+1,
  scheduledWatchdogInvocations:true,fundingWrites:0,workloadStarts:0,manualLambdaInvocations:0,automaticRetries:false,deletions:0},
 requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_UPSTREAM_IAM_ADOPTION_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,manifestHash,packetHash,
 sourceInventoryHash:packet.run.manifest.sourceInventoryHash,permissionReadbackHash:permission.permissionReadbackHash,deadline:proposal.deadline,
 approvalExpiresAt:proposal.approvalExpiresAt,effectiveMaximumCloudFormationWrites:proposal.effects.effectiveMaximumCloudFormationWrites,
 maximumAwsWrites:proposal.effects.maximumAwsWrites,awsCalls:0,awsWrites:0},null,2));
