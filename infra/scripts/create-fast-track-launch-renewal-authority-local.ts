/** LOCAL ONLY. Binds the exact approved renewal packet to fresh read-only
 * evidence. It performs no AWS call and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-fast-track-launch-renewal-proposal-2f5d8473-fb19-4035-afc1-0c43ed2d990a'),
 baselineDirectory=join(root,'artifacts/step14b/adaptive-baseline-81908989-de7b-4373-92f6-3844ec11d8ea'),
 permissionPath=join(root,'artifacts/step14b/adaptive-release-permissions-2a505787-1716-4857-8bd2-f619754bef96/evidence.json'),
 budgetDirectory=join(root,'artifacts/step14b/budget-readiness-d2227b6e-0f1b-412d-a02b-3aae5a4db315'),expected={
 approvalId:'ADAPTIVE-LAUNCH-BINDING-RENEWAL-20260930112822',
 manifestHash:'sha256:8a675ea2cae9f8ebbb5e3c511170fddeb71c85d709a4007b0085d8c957f10f7c',
 packetHash:'sha256:14a6bc9196cb49440347506c585e1977215ce22a47442e61d99031e0e3d2e7d0',
 sourceInventoryHash:'sha256:11cfec7d7ec21c18de64dd8ba582128cad9c892f84770efa28410d475375c486',
 permissionReadbackHash:'sha256:d292536de38ae18490ab5b268c5b81ef669a6c8ed9a3a606a6b1407c4ce08839',
 executionHash:'sha256:17ac37d7531c6dc7618ae3fb0abcbbc5a1b1931e5eeaf96d7348bf1c135d25a0',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f'} as const,
 read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
assert.equal(process.argv.length,3);const label=process.argv[2];assert(label==='preflight'||label==='apply');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),packet=read(packetPath),proposal=read(proposalPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);assert.equal(proposal.packetHash,expected.packetHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.deepEqual(packet.run.phases,['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,12);assert.equal(proposal.effects.maximumAuxiliaryWrites,0);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');
const baseline=read(join(baselineDirectory,'complete.json')),execution=read(join(baselineDirectory,'ExecutionPlane-live-template-hash.json')),
 control=read(join(baselineDirectory,'ControlPlane-live-template-hash.json')),permission=read(permissionPath),budget=read(join(budgetDirectory,'complete.json'));
assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);assert.equal(baseline.inspectedWorkflowsIdle,true);
assert.equal('sha256:'+execution.sha256,expected.executionHash);assert.equal('sha256:'+control.sha256,expected.controlHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'],expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'],expected.controlHash);
for(const status of ['RUNNING','PENDING'])assert.deepEqual(read(join(baselineDirectory,`ecs-${status}.json`)).taskArns,[]);
const workflows=readdirSync(baselineDirectory).filter(name=>name.endsWith('-running.json'));assert.equal(workflows.length,8);
for(const name of workflows)assert.deepEqual(read(join(baselineDirectory,name)).executions,[]);
assert.equal(permission.readOnly,true);assert.equal(permission.permissionReadbackHash,expected.permissionReadbackHash);assert.equal(budget.readOnly,true);
assert.equal(budget.summaries.find((row:any)=>row.validated.scope==='account').validated.limitMicroUsd,20_000_000);
assert.equal(budget.summaries.find((row:any)=>row.validated.scope==='dev').validated.limitMicroUsd,8_000_000);
const now=Math.floor(Date.now()/1000);for(const [name,at,maxAge] of [
 ['baseline',Date.parse(baseline.completedAt)/1000,900],['permissions',Date.parse(permission.observedAt)/1000,900],['budgets',Date.parse(budget.observedAt)/1000,900]] as const)
 assert(now>=at&&now-at<=maxAge,`${name} evidence is stale`);
assert(now<packet.milestones.specification.deadline,'service window expired');assert(now<packet.run.group.expiresAt,'approval expired');
const approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,manifestHash:expected.manifestHash,
 issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true},approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
try{writeFileSync(approvalPath,approvalRaw,{flag:'wx'});}catch{assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);}
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases??adaptiveReleasePhases,external:packet.run.externalDependencies??{},
 ...(packet.run.historicalDependencies?{historical:packet.run.historicalDependencies}:{}),...(packet.run.inProgressAdoptions?{adoptions:packet.run.inProgressAdoptions}:{}),
 ...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})}),quiescence={baseline:{completedAt:baseline.completedAt,calls:baseline.calls,
 knownStateMachines:baseline.knownStateMachines},stacks:{execution:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},
 workflows:Object.fromEntries(workflows.sort().map(name=>[name,[]]))},adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,
 packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash},readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',
 observedAt:now,expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,permissionReadbackHash:expected.permissionReadbackHash,
 financialEvidenceHash:releaseHash(budget),quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),
 tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false},readinessPath=join(proposalDirectory,`readiness-${label}.json`);
writeFileSync(readinessPath,JSON.stringify(readiness)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_LAUNCH_RENEWAL_AUTHORITY',label,approvalPath,readinessPath,readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
