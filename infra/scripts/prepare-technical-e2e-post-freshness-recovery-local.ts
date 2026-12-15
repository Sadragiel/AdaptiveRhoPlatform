/** LOCAL ONLY. Adopts an exactly completed freshness installation from a
 * stopped combined run. No capsule, CloudFormation or operator write occurs. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {inspectTechnicalE2eCombinedPacketV2,type TechnicalE2eCombinedPacketV2} from '../lib/technical-e2e-combined-v2.js';
import {technicalE2eCompletedFreshnessEvidence} from './support/technical-e2e-combined-authority.js';
import {technicalE2eSourceInventoryPaths} from './support/technical-e2e-source-inventory.js';

assert.equal(process.argv.length,4,'usage: <prior-packet.json> <prior-live-run-directory>');
const [packetArg,runArg]=process.argv.slice(2),root=resolve(__dirname,'../..');
for(const value of [packetArg,runArg])assert(!value.includes('..')&&!value.includes('\\')&&!value.startsWith('/'));
const absolute=(value:string)=>join(root,value),canonical=(path:string)=>{const raw=readFileSync(absolute(path),'utf8'),value=JSON.parse(raw);assert.equal(JSON.stringify(value)+'\n',raw);return{raw,value};},
 prior=canonical(packetArg),old=prior.value as any,priorPacketHash=contentHash(Buffer.from(prior.raw));
assert.equal(old.schemaVersion,'14B.technical-e2e-combined-packet.6');
assert.equal(priorPacketHash,'sha256:d33400c246f52eb1c1fc6744ea435e863669e1be3aca2f929aaec503ddbc3011');
assert.equal(old.approvalId,'ADAPTIVE-TECHNICAL-E2E-20261009081845');
const readRun=(path:string)=>canonical(runArg+'/'+path).value,
 intentRecord=canonical(runArg+'/combined-journal/freshness-installation.intent.json'),intent=intentRecord.value,
 launchCompletion=readRun('journal/launch-binding--complete.json'),capsuleAdoption=old.deploymentPacket.run.auxiliaryAdoptions['launch-capsule'],
 capsuleReceipt=capsuleAdoption.receipt;
assert.equal(intent.packetHash,priorPacketHash);assert.equal(intent.kind,'intent');
assert.equal(contentHash(Buffer.from(intentRecord.raw)),'sha256:52d2d53972b78ad4bbbc3eb0ff1bdce992b2776d9d092a67d30601e2dc93f516');
assert(!existsSync(absolute(runArg+'/combined-journal/freshness-installation.ack.json')),'stopped freshness step already acknowledged');
for(const step of ['routing-renewal','operator-submission','result-verification'])for(const kind of ['intent','ack'])
 assert(!existsSync(absolute(`${runArg}/combined-journal/${step}.${kind}.json`)),`unexpected later combined ${step} ${kind}`);
assert(!existsSync(absolute(runArg+'/journal/group--complete.json')),'unexpected group completion changes reconciliation boundary');
assert.equal(contentHash(Buffer.from(JSON.stringify({'launch-binding':launchCompletion}))),
 'sha256:9bd9a4145948d508c42c5f369d64c3b7cc1393931d528d99a0b2a4459f484914');
assert.equal(contentHash(Buffer.from(JSON.stringify(capsuleAdoption))),old.freshnessInstallation.capsuleAdoptionHash);
assert.equal(releaseHash(capsuleAdoption.plan),capsuleReceipt.planHash);
assert.equal(contentHash(Buffer.from(JSON.stringify(capsuleReceipt))),
 'sha256:463114a19dd84d4ebfa358aff651c8655be5e11fe3283870be16fe19fa6b6b2a');
const baseAdoption=technicalE2eCompletedFreshnessEvidence(priorPacketHash,{},launchCompletion,capsuleReceipt),
 adoption={priorPacketHash,freshnessIntentHash:contentHash(Buffer.from(intentRecord.raw)),launchCompletionHash:baseAdoption.launchCompletionHash,
  launchCompletionEvidenceHash:contentHash(Buffer.from(JSON.stringify({'launch-binding':launchCompletion}))),
  capsuleReceiptHash:baseAdoption.capsuleReceiptHash},
 now=Math.floor(Date.now()/1000),deadline=old.serviceWindow.deadline;
assert(deadline-now>=old.timing.minimumApplyRemainingSeconds,'insufficient remaining adopted service window');
const stamp=new Date(now*1000).toISOString().replace(/[-:T]/g,'').slice(0,14),approvalId=`ADAPTIVE-TECHNICAL-E2E-${stamp}`,
 live=`artifacts/pre-pilot/adaptive-release-live-${approvalId.toLowerCase()}`,
 inventory=Object.fromEntries(technicalE2eSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))])),
 sourceInventoryHash=releaseHash(inventory),packet:TechnicalE2eCombinedPacketV2={...structuredClone(old),
  schemaVersion:'14B.technical-e2e-combined-packet.6',approvalId,issuedAt:now,expiresAt:deadline,sourceInventoryHash,
  freshnessInstallation:{mode:'reconciled-active-launch-binding-adoption',diagnosticEvidenceHash:old.freshnessInstallation.diagnosticEvidenceHash,
   completedChainHash:old.freshnessInstallation.completedChainHash,...adoption},
  limits:{...old.limits,maximumCloudFormationWrites:0,maximumCapsulePublications:0},
  directories:{combinedJournal:live+'/combined-journal',operatorJournal:live+'/operator-journal'}};
inspectTechnicalE2eCombinedPacketV2(packet,now);const packetRaw=JSON.stringify(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw)),
 manifest={schemaVersion:'14B.technical-e2e-post-freshness-recovery-manifest.1',approvalId,issuedAt:now,expiresAt:deadline,sourceInventoryHash,
  ...adoption,serviceWindow:packet.serviceWindow,limits:packet.limits,automaticRetries:false},manifestHash=releaseHash(manifest),
 out=join(root,'artifacts/pre-pilot','technical-e2e-post-freshness-recovery-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest)+'\n',{flag:'wx'});
writeFileSync(join(out,'packet.json'),packetRaw,{flag:'wx'});writeFileSync(join(out,'proposal.json'),JSON.stringify({
 schemaVersion:'14B.technical-e2e-post-freshness-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,manifestHash,packetHash,
 sourceInventoryHash,priorPacket:packetArg,priorRun:runArg,adoption,serviceDeadline:new Date(deadline*1000).toISOString(),
 effects:{cloudFormationWrites:0,capsulePublications:0,routingRenewalWrites:1,operatorMutationCalls:4,workflowStarts:1,automaticRetries:false},
 requiresExplicitUserApproval:true,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_TECHNICAL_E2E_POST_FRESHNESS_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),
 approvalId,manifestHash,packetHash,sourceInventoryHash,serviceDeadline:new Date(deadline*1000).toISOString(),awsCalls:0,awsWrites:0},null,2));
