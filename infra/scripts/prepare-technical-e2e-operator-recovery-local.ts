/** LOCAL ONLY. Adopts the exact completed freshness/routing prefix and creates
 * a new packet whose only write-capable stages are operator submission and
 * result verification. The prior pending operator intent is never resumed. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {inspectTechnicalE2eCombinedPacketV2,type TechnicalE2eCombinedPacketV2} from '../lib/technical-e2e-combined-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {technicalE2eSourceInventoryPaths} from './support/technical-e2e-source-inventory.js';
import {verifyTechnicalE2eRoutingAdoption} from './support/technical-e2e-routing-adoption.js';

assert.equal(process.argv.length,3,'usage: <permission-evidence.json>');
const [permissionArg]=process.argv.slice(2),root=resolve(__dirname,'../..'),
 priorPacketArg='artifacts/pre-pilot/technical-e2e-operator-recovery-proposal-d066fd21-af5c-4401-bca1-3868f87de792/packet.json',
 priorRun='artifacts/pre-pilot/adaptive-release-live-adaptive-technical-e2e-20261009102751',
 permissionRenewalArg='artifacts/pre-pilot/operator-result-read-permission-renewal-20261009T110956Z/evidence.json';
for(const value of [permissionArg])assert(!value.includes('..')&&!value.includes('\\')&&!value.startsWith('/'));
const absolute=(path:string)=>join(root,path),canonical=(path:string)=>{const raw=readFileSync(absolute(path),'utf8'),value=JSON.parse(raw);assert.equal(JSON.stringify(value)+'\n',raw);return{raw,value};},
 readJson=(path:string)=>JSON.parse(readFileSync(absolute(path),'utf8'));
const prior=canonical(priorPacketArg),old=prior.value as TechnicalE2eCombinedPacketV2,priorPacketHash=contentHash(Buffer.from(prior.raw));
assert.equal(priorPacketHash,'sha256:569399b21d16d672e7d09e9a870f6ca2bfa42ca73c143017da2d660298973d7d');
assert.equal(old.approvalId,'ADAPTIVE-TECHNICAL-E2E-20261009102751');
assert.equal(old.schemaVersion,'14B.technical-e2e-combined-packet.7');
const permission=readJson(permissionArg),renewal=canonical(permissionRenewalArg),renewalHash=contentHash(Buffer.from(renewal.raw));
assert.equal(permission.schemaVersion,'14B.adaptive-release-permission-evidence.1');
assert.equal(permission.permissionReadbackHash,'sha256:f2c4b5f5a7f9bd02d9cda136e3931dbeb9e25b509e8f09effd10456ca7921712');
assert.equal(permission.readOnly,true);assert.equal(permission.deploymentAuthorized,false);assert.equal(permission.fundingAuthorized,false);assert.equal(permission.workloadLaunchAuthorized,false);
assert.equal(renewal.value.schemaVersion,'14B.technical-e2e-operator-result-read-permission-renewal.1');
assert.equal(renewal.value.permissionReadbackHash,permission.permissionReadbackHash);assert.equal(renewal.value.newDefaultVersion,'v6');
assert.equal(renewal.value.deletedVersion,'v1');assert.equal(renewal.value.allSimulationsAllowed,true);assert.equal(renewal.value.awsWrites,2);
const combined=priorRun+'/combined-journal',operatorDir=priorRun+'/operator-journal',readRecord=(name:string)=>canonical(combined+'/'+name),
 freshness=readRecord('freshness-installation.ack.json'),routing=readRecord('routing-renewal.ack.json'),intent=readRecord('operator-submission.intent.json');
assert.equal(contentHash(Buffer.from(freshness.raw)),'sha256:24e5e0f45e45b088b1fc7e7ed015af3bfa46b6481ada869428ec3d351e82a7a4');
assert.equal(contentHash(Buffer.from(routing.raw)),'sha256:6b049b764445724ceb757da5dc6997fcaf8a1387cfe95e0367c19c6effa63e61');
assert.equal(contentHash(Buffer.from(intent.raw)),'sha256:f8108de640eb990a527b024fc6df65e2b171f7513ca38074bd75ca1495614dfa');
for(const [record,step,kind] of [[freshness.value,'freshness-installation','ack'],[routing.value,'routing-renewal','ack'],[intent.value,'operator-submission','intent']] as const){
 assert.equal(record.schemaVersion,'14B.technical-e2e-combined-journal.1');assert.equal(record.packetHash,priorPacketHash);assert.equal(record.step,step);assert.equal(record.kind,kind);}
for(const name of ['operator-submission.ack.json','result-verification.intent.json','result-verification.ack.json'])assert(!existsSync(absolute(combined+'/'+name)),`prior combined journal advanced: ${name}`);
const operatorEntries=existsSync(absolute(operatorDir))?readdirSync(absolute(operatorDir)).sort():[];assert.deepEqual(operatorEntries,[],'prior operator journal is not empty');
const operatorJournalAbsenceHash=releaseHash({schemaVersion:'14B.technical-e2e-operator-journal-absence.1',priorPacketHash,priorOperatorJournal:operatorDir,entries:operatorEntries});
const now=Math.floor(Date.now()/1000),deadline=old.serviceWindow.deadline;assert(deadline-now>=old.timing.minimumApplyRemainingSeconds,'insufficient remaining operator recovery window');
const approvalId='ADAPTIVE-TECHNICAL-E2E-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,
 inventory=Object.fromEntries(technicalE2eSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))])),sourceInventoryHash=releaseHash(inventory),
 deployment=structuredClone(old.deploymentPacket) as AdaptiveReleaseExecutionPacket;
deployment.run.group={...deployment.run.group,approvalId,issuedAt:now,expiresAt:deadline};
deployment.run.manifest={...deployment.run.manifest,sourceInventoryHash,permissionReadbackHash:permission.permissionReadbackHash};
deployment.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(deployment));
const deploymentManifestHash=releaseHash(deployment.run.manifest);deployment.run.group.approvedInventoryHash=deploymentManifestHash;deployment.proposalManifestHash=deploymentManifestHash;
validateAdaptiveReleaseExecutionPacket(deployment);
const deploymentEvidence={...structuredClone(old.operator.deploymentEvidence as any),manifestHash:deploymentManifestHash},
 operatorPlan={...(structuredClone(old.operator.plan) as ScientificOperatorPlanV2),reviewedDeploymentEvidenceHash:contentHash(Buffer.from(JSON.stringify(deploymentEvidence)))},
 operatorReviewed=inspectScientificOperatorPlanV2(operatorPlan,now),routingAdoption={mode:'completed-routing-no-write-adoption' as const,priorPacketHash,
  priorCombinedJournal:combined,priorOperatorJournal:operatorDir,freshnessAckHash:contentHash(Buffer.from(freshness.raw)),routingAckHash:contentHash(Buffer.from(routing.raw)),
  operatorIntentHash:contentHash(Buffer.from(intent.raw)),operatorJournalAbsenceHash},
 packet:TechnicalE2eCombinedPacketV2={...structuredClone(old),schemaVersion:'14B.technical-e2e-combined-packet.7',approvalId,issuedAt:now,expiresAt:deadline,
  sourceInventoryHash,deploymentPacket:deployment,routingAdoption,operator:{plan:operatorPlan,planHash:operatorReviewed.planHash,cost:old.operator.cost,deploymentEvidence},
  limits:{...old.limits,maximumRoutingRenewalWrites:0},directories:{combinedJournal:live+'/combined-journal',operatorJournal:live+'/operator-journal'}};
const inspected=inspectTechnicalE2eCombinedPacketV2(packet,now);verifyTechnicalE2eRoutingAdoption(root,packet);
const packetRaw=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw));assert.equal(packetHash,inspected.packetHash);
const manifest={schemaVersion:'14B.technical-e2e-operator-recovery-manifest.1',approvalId,issuedAt:now,expiresAt:deadline,sourceInventoryHash,
 permissionReadbackHash:permission.permissionReadbackHash,permissionRenewalEvidenceHash:renewalHash,...routingAdoption,
 operatorPlanHash:operatorReviewed.planHash,serviceWindow:packet.serviceWindow,limits:packet.limits,automaticRetries:false},manifestHash=releaseHash(manifest),
 out=join(root,'artifacts/pre-pilot','technical-e2e-operator-recovery-proposal-'+randomUUID());mkdirSync(out,{recursive:true});
for(const[name,value]of Object.entries({'source-inventory.json':inventory,'manifest.json':manifest,'packet.json':packet}))writeFileSync(join(out,name),JSON.stringify(value)+'\n',{flag:'wx'});
writeFileSync(join(out,'proposal.json'),JSON.stringify({schemaVersion:'14B.technical-e2e-operator-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),
 approvalId,manifestHash,packetHash,sourceInventoryHash,permissionEvidence:permissionArg,permissionReadbackHash:permission.permissionReadbackHash,
 permissionRenewalEvidence:permissionRenewalArg,permissionRenewalEvidenceHash:renewalHash,priorPacket:priorPacketArg,priorPacketHash,routingAdoption,
 effects:{cloudFormationWrites:0,capsulePublications:0,routingRenewalWrites:0,operatorMutationCalls:4,workflowStarts:1,automaticRetries:false},
 serviceDeadline:new Date(deadline*1000).toISOString(),requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_TECHNICAL_E2E_OPERATOR_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,
 sourceInventoryHash,manifestHash,packetHash,operatorPlanHash:operatorReviewed.planHash,permissionReadbackHash:permission.permissionReadbackHash,
 permissionRenewalEvidenceHash:renewalHash,serviceDeadline:new Date(deadline*1000).toISOString(),awsCalls:0,awsWrites:0},null,2));
