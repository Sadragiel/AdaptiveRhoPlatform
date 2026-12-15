/** LOCAL ONLY. Creates a fresh combined packet that adopts the exact completed
 * register prefix and permits only the three remaining operator mutations. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {inspectTechnicalE2eCombinedPacketV2,type TechnicalE2eCombinedPacketV2} from '../lib/technical-e2e-combined-v2.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {technicalE2eSourceInventoryPaths} from './support/technical-e2e-source-inventory.js';
import {verifyTechnicalE2eRoutingAdoption} from './support/technical-e2e-routing-adoption.js';
import {verifyTechnicalE2eOperatorRegisterAdoption} from './support/technical-e2e-operator-register-adoption.js';

assert.equal(process.argv.length,6,'usage: <permission> <reconciliation> <baseline-complete> <budget-complete>');
const [permissionArg,reconciliationArg,baselineArg,budgetArg]=process.argv.slice(2),root=resolve(__dirname,'../..'),
 priorPacketArg='artifacts/pre-pilot/technical-e2e-operator-recovery-proposal-e6e1615e-f91d-431f-abc3-7c7f6cb31905/packet.json',
 priorRun='artifacts/pre-pilot/adaptive-release-live-adaptive-technical-e2e-20261009111245';
for(const value of [permissionArg,reconciliationArg,baselineArg,budgetArg])assert(!value.includes('..')&&!value.includes('\\')&&!value.startsWith('/'));
const absolute=(path:string)=>join(root,path),raw=(path:string)=>readFileSync(absolute(path),'utf8'),read=(path:string)=>JSON.parse(raw(path)),hash=(path:string)=>contentHash(Buffer.from(raw(path)));
const priorRaw=raw(priorPacketArg),old=JSON.parse(priorRaw) as TechnicalE2eCombinedPacketV2,priorPacketHash=contentHash(Buffer.from(priorRaw));
assert.equal(JSON.stringify(old)+'\n',priorRaw);assert.equal(priorPacketHash,'sha256:10d0e1efd2a607fb4af76c48eff2c5fa2ad6e1c4db74fcbf930fc16791f3d22b');
assert.equal(old.approvalId,'ADAPTIVE-TECHNICAL-E2E-20261009111245');assert.equal(old.operator.planHash,'sha256:3929465fa65296de4d5aa8105f834071751376a97d5398a41c7ef14f6612af79');
const permission=read(permissionArg);assert.equal(permission.schemaVersion,'14B.adaptive-release-permission-evidence.1');assert.equal(permission.permissionReadbackHash,'sha256:f2c4b5f5a7f9bd02d9cda136e3931dbeb9e25b509e8f09effd10456ca7921712');assert.equal(permission.readOnly,true);
const reconciliation=read(reconciliationArg),reconciliationHash=hash(reconciliationArg);assert.equal(reconciliationHash,'sha256:831c8cf80142241f16d02070530268462b4b0eb7fed35a460231c2e3c16a87f9');
assert.equal(reconciliation.schemaVersion,'14B.technical-e2e-post-register-reconciliation.1');assert.equal(reconciliation.exactRegistrationVerified,true);assert.equal(reconciliation.parentExecutionAbsent,true);
assert.equal(reconciliation.fundingCalls,0);assert.equal(reconciliation.workflowStarts,0);assert.equal(reconciliation.fargateStarts,0);assert.equal(reconciliation.awsWrites,0);
const baseline=read(baselineArg),budget=read(budgetArg);assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);assert.equal(baseline.inspectedWorkflowsIdle,true);assert.equal(baseline.knownStateMachines,8);
assert.equal(budget.schemaVersion,'14B.post-repair-budget-readiness.1');assert.equal(budget.readOnly,true);assert.equal(budget.awsWrites,0);
const combined=priorRun+'/combined-journal',operator=priorRun+'/operator-journal',combinedIntentHash=hash(combined+'/operator-submission.intent.json'),
 registerIntentHash=hash(operator+'/v2-adaptive-acceptance-20260917.register.intent.json'),registerAckHash=hash(operator+'/v2-adaptive-acceptance-20260917.register.ack.json');
assert.equal(combinedIntentHash,'sha256:f0c64163e9e91bbb8d4430e9a941d3793ad52b82cc8d931de3375ef568b11d6c');
assert.equal(registerIntentHash,'sha256:343a11a800ec675b448637f59d16def335699eaa3200b6f563b71e66610474b8');assert.equal(registerAckHash,'sha256:4d3bdbd71092c077e52f25a08c03d4989748ef49e12a660be669cc514ce22583');
const now=Math.floor(Date.now()/1000),deadline=old.serviceWindow.deadline;assert(deadline-now>=old.timing.minimumApplyRemainingSeconds,'insufficient recovery window');
const approvalId='ADAPTIVE-TECHNICAL-E2E-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,
 inventory=Object.fromEntries(technicalE2eSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))])),sourceInventoryHash=releaseHash(inventory),
 deployment=structuredClone(old.deploymentPacket) as AdaptiveReleaseExecutionPacket;
deployment.run.group={...deployment.run.group,approvalId,issuedAt:now,expiresAt:deadline};deployment.run.manifest={...deployment.run.manifest,sourceInventoryHash,permissionReadbackHash:permission.permissionReadbackHash};
deployment.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(deployment));const deploymentManifestHash=releaseHash(deployment.run.manifest);deployment.run.group.approvedInventoryHash=deploymentManifestHash;deployment.proposalManifestHash=deploymentManifestHash;validateAdaptiveReleaseExecutionPacket(deployment);
const operatorAdoption={mode:'completed-register-prefix-no-write-adoption' as const,priorPacket:priorPacketArg,priorPacketHash,priorCombinedJournal:combined,priorOperatorJournal:operator,
 combinedOperatorIntentHash:combinedIntentHash,registerIntentHash,registerAckHash,reconciliationEvidence:reconciliationArg,reconciliationEvidenceHash:reconciliationHash},
 packet:TechnicalE2eCombinedPacketV2={...structuredClone(old),approvalId,issuedAt:now,expiresAt:deadline,sourceInventoryHash,deploymentPacket:deployment,operatorAdoption,
  limits:{...old.limits,maximumOperatorMutationCalls:3},directories:{combinedJournal:live+'/combined-journal',operatorJournal:operator}};
const inspected=inspectTechnicalE2eCombinedPacketV2(packet,now);verifyTechnicalE2eRoutingAdoption(root,packet);verifyTechnicalE2eOperatorRegisterAdoption(root,packet);
const packetRaw=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw));assert.equal(packetHash,inspected.packetHash);
const manifest={schemaVersion:'14B.technical-e2e-post-register-recovery-manifest.1',approvalId,issuedAt:now,expiresAt:deadline,sourceInventoryHash,permissionReadbackHash:permission.permissionReadbackHash,
 priorPacketHash,operatorPlanHash:packet.operator.planHash,operatorAdoption,baselineEvidenceHash:hash(baselineArg),budgetEvidenceHash:hash(budgetArg),serviceWindow:packet.serviceWindow,
 effects:{cloudFormationWrites:0,capsulePublications:0,routingRenewalWrites:0,operatorMutationCallsRemaining:3,workflowStartsRemaining:1,automaticRetries:false}},manifestHash=releaseHash(manifest),
 out=join(root,'artifacts/pre-pilot','technical-e2e-post-register-recovery-proposal-'+randomUUID());mkdirSync(out,{recursive:true});
for(const[name,value]of Object.entries({'source-inventory.json':inventory,'manifest.json':manifest,'packet.json':packet}))writeFileSync(join(out,name),JSON.stringify(value)+'\n',{flag:'wx'});
writeFileSync(join(out,'proposal.json'),JSON.stringify({schemaVersion:'14B.technical-e2e-post-register-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,manifestHash,packetHash,sourceInventoryHash,
 permissionEvidence:permissionArg,permissionReadbackHash:permission.permissionReadbackHash,reconciliationEvidence:reconciliationArg,reconciliationEvidenceHash:reconciliationHash,
 baselineEvidence:baselineArg,baselineEvidenceHash:hash(baselineArg),budgetEvidence:budgetArg,budgetEvidenceHash:hash(budgetArg),priorPacket:priorPacketArg,priorPacketHash,operatorAdoption,
 effects:manifest.effects,serviceDeadline:new Date(deadline*1000).toISOString(),requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_TECHNICAL_E2E_POST_REGISTER_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,sourceInventoryHash,manifestHash,packetHash,
 operatorPlanHash:packet.operator.planHash,reconciliationEvidenceHash:reconciliationHash,permissionReadbackHash:permission.permissionReadbackHash,serviceDeadline:new Date(deadline*1000).toISOString(),awsCalls:0,awsWrites:0},null,2));
