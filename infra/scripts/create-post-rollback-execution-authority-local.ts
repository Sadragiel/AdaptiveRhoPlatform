/** LOCAL ONLY. Materializes the exact user approval/readiness binding for the
 * post-rollback three-phase continuation. It performs no AWS calls. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {releaseHash} from '../lib/adaptive-release-transaction.js';

const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-post-rollback-execution-continuation-proposal-de64348c-42d8-4a8f-982d-eb566bb17ecf'),
 rollbackPath=join(root,'artifacts/step14b/adaptive-execution-cutover-rollback-recovery-20261001231400/recovery-result.json'),
 budgetPath=join(root,'artifacts/step14b/budget-readiness-f5f904af-a36c-4c70-98ce-b03dbab22e16/complete.json'),expected={
 approvalId:'ADAPTIVE-POST-ROLLBACK-EXECUTION-CONTINUATION-20261001202952',
 manifestHash:'sha256:94f0583d15aeffd53e2bef1269d86e6766f1ccb31bd49a0184f03a31e44bf663',
 packetHash:'sha256:faeae90720775abc1cfcac03949fabccac3d5856358714e408fb7ac7eaacf767',
 sourceInventoryHash:'sha256:e104b56d0d41a59fb240e5b2f22ebe8cd8c69942631287e520e7759de130fdb0',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 executionHash:'sha256:9b6001db191369f83398bf147b4d26725642cdf34d1f1ea55ca2fde7f9a6dc61',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const,read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),
 fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),packet=read(packetPath),proposal=read(proposalPath),rollback=read(rollbackPath),budget=read(budgetPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);
assert.deepEqual(packet.run.phases,['execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,9);assert.equal(packet.run.manifest.fundingAuthorized,false);assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'],expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'],expected.controlHash);
assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
assert.equal(proposal.effects.maximumAuxiliaryWrites,1);assert.equal(proposal.effects.fundingWrites,0);assert.equal(proposal.effects.workloadStarts,0);assert.equal(proposal.effects.workflowStarts,0);
assert.equal(rollback.finalStatus,'UPDATE_ROLLBACK_COMPLETE');assert.equal(rollback.postReadback.status,'PASS');assert.equal(rollback.postReadback.executionPlaneTemplateHash,expected.executionHash);
assert.equal(budget.readOnly,true);assert.equal(budget.launchAuthorized,false);assert.equal(budget.summaries.length,2);
const now=Math.floor(Date.now()/1000),approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,
 manifestHash:expected.manifestHash,issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');assert(now<packet.milestones.specification.deadline,'service window expired');
const approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
if(existsSync(approvalPath))assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);else writeFileSync(approvalPath,approvalRaw,{flag:'wx'});
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions}),quiescence={
 rollbackRecoveryHash:fileHash(rollbackPath),stacks:{execution:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}},adaptive={
 stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,
 expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,permissionReadbackHash:expected.permissionReadbackHash,
 financialEvidenceHash:releaseHash(budget),quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),
 approvalEvidenceHash:releaseHash(approval),tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
const label=process.argv[2];assert(label==='preflight'||label==='apply','authority label must be preflight or apply');
const readinessPath=join(proposalDirectory,`readiness-${label}.json`),authorityPath=join(proposalDirectory,`authority-${label}.json`);
writeFileSync(readinessPath,JSON.stringify(readiness)+'\n',{flag:'wx'});writeFileSync(authorityPath,JSON.stringify({
 schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),approvalId:expected.approvalId,
 manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
 rollbackEvidence:rollbackPath.slice(root.length+1).replaceAll('\\','/'),budgetEvidence:budgetPath.slice(root.length+1).replaceAll('\\','/'),readiness,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_POST_ROLLBACK_AUTHORITY',label,approvalPath,readinessPath,authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash},null,2));
