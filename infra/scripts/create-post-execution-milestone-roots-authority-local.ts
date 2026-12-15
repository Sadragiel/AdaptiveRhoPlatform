/** LOCAL ONLY. Binds the exact user-approved milestone-roots continuation.
 * It performs no AWS calls and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,3);const label=process.argv[2];assert(label==='resume');
const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-post-execution-milestone-roots-continuation-proposal-88bf2a0e-bd9d-4d47-b45e-94b881d4431b'),
 baselineDirectory=join(root,'artifacts/step14b/adaptive-baseline-f0544d9f-0116-4143-91c9-4a937692d5da'),
 permissionPath=join(root,'artifacts/step14b/adaptive-release-permissions-2866056e-600e-420f-99e3-6c4907501a1e/evidence.json'),
 budgetPath=join(root,'artifacts/step14b/budget-readiness-a8ab90d6-6489-4168-a07c-f09ea591ceaa/complete.json');
const expected={approvalId:'ADAPTIVE-POST-EXECUTION-MILESTONE-ROOTS-CONTINUATION-20261004185300',
 manifestHash:'sha256:462d406da547b9789a1d77e17b68ac81561e480b8fd91a9a28b70e32db770450',
 packetHash:'sha256:2b29a15053d0852aba90f06c6816e087b80885d7072667874b907694e5f59f6e',
 sourceInventoryHash:'sha256:dead749cffa2d40342b283b1b827c52d3f685e76b36ace3cfb3a39ddcbb9bf76',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 executionHash:'sha256:5f3457607e9836c5840f6f025ca40de939d1c6b21ef8bf30bbd11557eb6e53c3',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
 recoveryHash:'sha256:8310d00a02109a777ddfec071a933ae5ae2c6fbe8fa5a5ff3841b76159e65e8e',
 baselineHash:'sha256:a29998a990f9b76575b3377c5e82047460a9b30631eceeb26dea088edc12701d',
 permissionEvidenceHash:'sha256:4ce9755c3700b380c0b5554af1d3209b97639edba47aaa631a00bfdc34aedd1d',
 budgetEvidenceHash:'sha256:a5e23574f289d3b263b7d4e9c9e4e3a1ccf34e82f7f6f5d59f7fb31c896e795e'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>contentHash(readFileSync(path));
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),packet=read(packetPath),proposal=read(proposalPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);assert.deepEqual(packet.run.phases,['parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,6);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,1);
assert.equal(proposal.effects.launchCapsule,'at-most-one-new-immutable-publication');
assert.equal(proposal.effects.scientificLaunchPlan,'exact-no-write-adoption');assert.equal(proposal.effects.scientificUpstreamRouting,'exact-no-write-adoption');
assert.equal(proposal.recoveryEvidenceHash,expected.recoveryHash);assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
assert.equal(packet.run.externalDependencies['execution-cutover'].installedTemplateHash,expected.executionHash);
assert.deepEqual(Object.keys(proposal.milestoneRoots.roots).sort(),['controller-binding','execution-cutover','upstream-iam']);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,fileHash(join(root,path))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');
const baseline=read(join(baselineDirectory,'complete.json')),permission=read(permissionPath),budget=read(budgetPath);
assert.equal(fileHash(join(baselineDirectory,'complete.json')),expected.baselineHash);assert.equal(fileHash(permissionPath),expected.permissionEvidenceHash);
assert.equal(fileHash(budgetPath),expected.budgetEvidenceHash);assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);
assert.equal(baseline.inspectedWorkflowsIdle,true);assert.equal(permission.readOnly,true);assert.equal(permission.permissionReadbackHash,expected.permissionReadbackHash);
assert.equal(budget.readOnly,true);assert.equal(budget.awsWrites,0);assert.equal(budget.awsReadCalls,2);
assert.equal('sha256:'+read(join(baselineDirectory,'ExecutionPlane-live-template-hash.json')).sha256,expected.executionHash);
assert.equal('sha256:'+read(join(baselineDirectory,'ControlPlane-live-template-hash.json')).sha256,expected.controlHash);
for(const status of ['RUNNING','PENDING'])assert.deepEqual(read(join(baselineDirectory,`ecs-${status}.json`)).taskArns,[]);
const workflowEvidence=readdirSync(baselineDirectory).filter(name=>name.endsWith('-running.json'));assert.equal(workflowEvidence.length,8);
for(const name of workflowEvidence)assert.deepEqual(read(join(baselineDirectory,name)).executions,[]);
const now=Math.floor(Date.now()/1000),fresh=(name:string,value:string)=>{const at=Math.floor(Date.parse(value)/1000);assert(now>=at&&now-at<=900,`${name} evidence is stale`);};
fresh('baseline',baseline.completedAt);fresh('permissions',permission.observedAt);fresh('budgets',budget.observedAt);
const approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,manifestHash:expected.manifestHash,
 issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');assert(now<packet.milestones.specification.deadline,'service window expired');
const approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
if(existsSync(approvalPath))assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);else writeFileSync(approvalPath,approvalRaw,{flag:'wx'});
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const quiescence={stacks:{execution:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}};
const adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,
 expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,permissionReadbackHash:expected.permissionReadbackHash,
 financialEvidenceHash:releaseHash(budget),quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),
 approvalEvidenceHash:releaseHash(approval),tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
assert(readiness.expiresAt>readiness.observedAt,'insufficient readiness window');
const readinessPath=join(proposalDirectory,`readiness-${label}.json`),authorityPath=join(proposalDirectory,`authority-${label}.json`),readinessRaw=JSON.stringify(readiness)+'\n';
if(existsSync(readinessPath))assert.equal(readFileSync(readinessPath,'utf8'),readinessRaw);else writeFileSync(readinessPath,readinessRaw,{flag:'wx'});
const authorityRaw=JSON.stringify({schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),
 approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
 recoveryEvidenceHash:expected.recoveryHash,readiness,awsCalls:0,awsWrites:0},null,2)+'\n';
if(existsSync(authorityPath))assert.equal(readFileSync(authorityPath,'utf8'),authorityRaw);else writeFileSync(authorityPath,authorityRaw,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_POST_EXECUTION_MILESTONE_ROOTS_AUTHORITY',label,approvalPath,readinessPath,authorityPath,
 readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
