/** LOCAL ONLY. Freezes the verified pilot-command compatibility repair and a
 * new, unused campaign identity. This is a preparation packet, not authority
 * for AWS/IAM writes, registration, funding, redrive or workflow execution. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {technicalE2eSourceInventoryPaths} from './support/technical-e2e-source-inventory.js';

const root=resolve(__dirname,'../..'),priorPacketPath='artifacts/pre-pilot/technical-e2e-post-register-recovery-proposal-ae7d163a-3354-4c4a-8864-fe831a8bb106/packet.json',
 diagnosticPath='artifacts/pre-pilot/technical-e2e-generation-task-definition-diagnostic-20261009T120500Z/evidence.json',
 absolute=(path:string)=>join(root,path),raw=(path:string)=>readFileSync(absolute(path)),read=(path:string)=>JSON.parse(raw(path).toString('utf8')),
 hashFile=(path:string)=>contentHash(raw(path)),now=Math.floor(Date.now()/1000),stamp=new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14);
const priorPacketHash=hashFile(priorPacketPath),diagnosticEvidenceHash=hashFile(diagnosticPath),diagnostic=read(diagnosticPath);
assert.equal(priorPacketHash,'sha256:72a84048dc2aa32695f015c24d5ee034255da97eca0f063e2655ecb3446539fb');
assert.equal(diagnosticEvidenceHash,'sha256:adbe83faa7fc4dcfba24bd102e1eaa8af7937171b2d75e39383d719c745bd75a');
assert.equal(diagnostic.campaignId,'v2-adaptive-acceptance-20260917');assert.equal(diagnostic.parentExecution.status,'FAILED');
assert.equal(diagnostic.durableState.launchIntentPresent,false);assert.equal(diagnostic.durableState.ecsTaskObserved,false);
assert.deepEqual(diagnostic.taskDefinitionComparison.actualCommand,['--pilot-python-v1']);
const inventory=Object.fromEntries(technicalE2eSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))])),
 sourceInventoryHash=releaseHash(inventory),approvalId=`ADAPTIVE-TECHNICAL-E2E-PILOT-COMMAND-RECOVERY-${stamp}`,
 campaignId=`v2-adaptive-e2e-${stamp.toLowerCase()}`;
const runtimeCompatibility={schemaVersion:'14B.pilot-task-command-compatibility.1',diagnosticEvidenceHash,
 pythonStages:['generation','evaluation','training','selection','reduction'],pythonCommand:['--pilot-python-v1'],
 executionStage:'execution',executionCommand:['--pilot-execution-v1'],scientificV2PathPreserved:true,
 exactBindings:['canonical-input','canonical-dispatch','task-definition-arn','task-definition-revision','family','image-digest','code-revision','task-role','execution-role','cpu','memory','network-mode','runtime-platform','container-identity','scratch-volume'],
 failClosedBefore:['LAUNCH_INTENT','ecs:RunTask']};
const packet={schemaVersion:'14B.technical-e2e-pilot-command-repair-packet.1',approvalId,issuedAt:now,sourceInventoryHash,
 failedCampaign:{campaignId:diagnostic.campaignId,priorPacketHash,parentExecutionArn:diagnostic.parentExecution.arn,status:'FAILED',redriveAllowed:false,
  fundingRepeatAllowed:false,parentStartRepeatAllowed:false},newCampaign:{campaignId,status:'UNREGISTERED',configurationHash:'sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e'},
 runtimeCompatibility,requiredNextAuthority:['fresh-read-only-preflight','new-campaign-launch-plan-and-routing-renewal','campaign-scoped-iam-renewal','result-read-iam-renewal','new-campaign-register-fund-and-single-parent-start'],
 limits:{awsCalls:0,awsWrites:0,cloudFormationWrites:0,iamWrites:0,campaignRegistrations:0,fundingCalls:0,workflowStarts:0,automaticRetries:false},executionAuthorized:false},
 manifest={schemaVersion:'14B.technical-e2e-pilot-command-repair-manifest.1',approvalId,issuedAt:now,sourceInventoryHash,diagnosticEvidenceHash,priorPacketHash,
 campaignId,runtimeCompatibilityHash:releaseHash(runtimeCompatibility),executionAuthorized:false,awsCalls:0,awsWrites:0},
 manifestHash=releaseHash(manifest),packetHash=releaseHash(packet),out=join(root,'artifacts/pre-pilot','technical-e2e-pilot-command-repair-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});
for(const[name,value]of Object.entries({'source-inventory.json':inventory,'manifest.json':manifest,'packet.json':packet}))writeFileSync(join(out,name),JSON.stringify(value)+'\n',{flag:'wx'});
writeFileSync(join(out,'proposal.json'),JSON.stringify({schemaVersion:'14B.technical-e2e-pilot-command-repair-proposal.1',createdAt:new Date(now*1000).toISOString(),approvalId,
 sourceInventoryHash,manifestHash,packetHash,diagnosticEvidence:diagnosticPath,diagnosticEvidenceHash,priorPacket:priorPacketPath,priorPacketHash,newCampaignId:campaignId,
 requiresExplicitAwsAndIamApproval:true,executionAuthorized:false,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_TECHNICAL_E2E_PILOT_COMMAND_REPAIR_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,
 newCampaignId:campaignId,sourceInventoryHash,manifestHash,packetHash,diagnosticEvidenceHash,awsCalls:0,awsWrites:0},null,2));
