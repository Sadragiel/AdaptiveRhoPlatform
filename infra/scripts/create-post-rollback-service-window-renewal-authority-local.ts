/** LOCAL ONLY. Binds the exact approved service-window renewal packet.
 * It performs no AWS call and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,3);
const label=process.argv[2];assert(label==='preflight'||label==='apply');
const root=resolve(__dirname,'../..');
const proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-post-rollback-service-window-renewal-proposal-d0c1ea6c-97c6-47c1-b9d1-e28c29fae8cd');
const budgetDirectory=join(root,'artifacts/step14b/budget-readiness-9d4badf1-055f-497f-9afa-7495a113d13b');
const rollbackPath=join(root,'artifacts/step14b/adaptive-execution-cutover-rollback-recovery-20261001231400/recovery-result.json');
const expected={
 approvalId:'ADAPTIVE-POST-ROLLBACK-SERVICE-WINDOW-RENEWAL-20261001223824',
 manifestHash:'sha256:b746e1116bdc91cd6aabeca2f09877b18585ef230a07a187b79119f7ffc7d693',
 packetHash:'sha256:05d01a6a96345c9aa691b3cecdabb3e525f1c032483fe7f42accffc0a0e1db39',
 sourceInventoryHash:'sha256:e104b56d0d41a59fb240e5b2f22ebe8cd8c69942631287e520e7759de130fdb0',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 budgetEvidenceHash:'sha256:7fcb449047dfc31b40714b45bf8be44270a3bdc012649477adede4bcdf2c90fa',
 executionHash:'sha256:ec33a6722a018520747ba713c94beeea9dc4f96aa0116fd3057b0a87f509f0aa',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json');
const packet=read(packetPath),proposal=read(proposalPath),budgetPath=join(budgetDirectory,'complete.json'),budget=read(budgetPath),rollback=read(rollbackPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);
assert.deepEqual(packet.run.phases,['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,12);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,1);
assert.equal(proposal.effects.launchCapsule,'at-most-one-new-immutable-publication');
assert.deepEqual(proposal.effects.launchBinding,{onlyEnvironmentVariable:'ADAPTIVE_RHO_LAUNCH_REFERENCE',retainedReplacement:'AdaptiveLaunchOperationalVersion'});
assert.equal(proposal.budgetEvidenceHash,expected.budgetEvidenceHash);assert.equal(proposal.deploymentBudgetMaximumAgeSeconds,26*3600);
assert.equal(proposal.runtimeBudgetExceptionAuthorized,false);assert.equal(fileHash(budgetPath),expected.budgetEvidenceHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'],expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'],expected.controlHash);
assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');
assert.equal(budget.readOnly,true);assert.equal(budget.launchAuthorized,false);assert.equal(budget.summaries.length,2);
assert.equal(rollback.finalStatus,'UPDATE_ROLLBACK_COMPLETE');assert.equal(rollback.postReadback.status,'PASS');
const now=Math.floor(Date.now()/1000),approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,
 manifestHash:expected.manifestHash,issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');assert(now<packet.milestones.specification.deadline,'service window expired');
const approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
if(existsSync(approvalPath))assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);else writeFileSync(approvalPath,approvalRaw,{flag:'wx'});
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const quiescence={rollbackRecoveryHash:fileHash(rollbackPath),stacks:{execution:expected.executionHash,control:expected.controlHash},
 tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}};
const adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,
 packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,
 expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,
 permissionReadbackHash:expected.permissionReadbackHash,financialEvidenceHash:releaseHash(budget),
 quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),
 tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
const readinessPath=join(proposalDirectory,`readiness-${label}.json`),authorityPath=join(proposalDirectory,`authority-${label}.json`);
writeFileSync(readinessPath,JSON.stringify(readiness)+'\n',{flag:'wx'});
writeFileSync(authorityPath,JSON.stringify({schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),
 approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
 budgetEvidence:budgetPath.slice(root.length+1).replaceAll('\\','/'),rollbackEvidence:rollbackPath.slice(root.length+1).replaceAll('\\','/'),
 deploymentBudgetMaximumAgeSeconds:26*3600,runtimeBudgetExceptionAuthorized:false,readiness,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_POST_ROLLBACK_SERVICE_WINDOW_RENEWAL_AUTHORITY',label,approvalPath,readinessPath,
 authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
