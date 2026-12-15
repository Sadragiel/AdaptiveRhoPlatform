/** LOCAL ONLY. Binds the exact user-approved two-phase continuation packet.
 * It performs no AWS calls and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,3);const label=process.argv[2];assert(label==='preflight'||label==='apply');
const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-post-execution-cutover-continuation-proposal-ff840e8d-cf50-4b5b-960f-ab5fd576dbd2'),
 baselineDirectory=join(root,'artifacts/step14b/adaptive-baseline-195b32ae-9e90-40dc-9385-12f295642ab3'),
 permissionPath=join(root,'artifacts/step14b/adaptive-release-permissions-0f53cf02-23ba-407f-b258-8ead3c5e2007/evidence.json'),
 budgetPath=join(root,'artifacts/step14b/budget-readiness-fdb5b0e4-1fac-4f19-8296-7e903ca368a4/complete.json');
const expected={approvalId:'ADAPTIVE-POST-EXECUTION-CUTOVER-CONTINUATION-20261004184202',
 manifestHash:'sha256:02f3b1cc1acfd39d527d64853c63369cc32955d0e967de995fdd06064428e04f',
 packetHash:'sha256:2eecf6d0bea3baab48d3bdd1a0e7c7dbe4cb863edb79d677124d03be7fadc09c',
 sourceInventoryHash:'sha256:5c99c72e097c1913a3eceaee37232289bb0d3f64cef0ada2f253a9a28fd80fce',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 executionHash:'sha256:5f3457607e9836c5840f6f025ca40de939d1c6b21ef8bf30bbd11557eb6e53c3',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
 recoveryHash:'sha256:8310d00a02109a777ddfec071a933ae5ae2c6fbe8fa5a5ff3841b76159e65e8e',
 baselineHash:'sha256:f0a1fb3b5ecd625af649d7aa4c8399bcafd359c803fa9e93492f11d7125a5da0',
 permissionEvidenceHash:'sha256:d43a0b85453388296fb54252217ce8917d078b2fd53c53795998400bf393acde',
 budgetEvidenceHash:'sha256:a0c71e359d8c30a5eadda88422e999f2390629f20023b319d1535d3d5ac3c6ca'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>contentHash(readFileSync(path));
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),packet=read(packetPath),proposal=read(proposalPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);assert.deepEqual(packet.run.phases,['parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,6);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,0);
assert.equal(proposal.recoveryEvidenceHash,expected.recoveryHash);assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
assert.equal(packet.run.externalDependencies['execution-cutover'].installedTemplateHash,expected.executionHash);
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
const now=Math.floor(Date.now()/1000),fresh=(label:string,value:string)=>{const at=Math.floor(Date.parse(value)/1000);assert(now>=at&&now-at<=900,`${label} evidence is stale`);};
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
console.log(JSON.stringify({status:'PASS_LOCAL_POST_EXECUTION_CUTOVER_CONTINUATION_AUTHORITY',label,approvalPath,readinessPath,authorityPath,
 readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
