/** LOCAL ONLY. Materializes short-lived authority for the exact user-approved
 * fast-track packet from fresh read-only evidence. It performs no AWS call. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveReleasePhases,releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

const root=resolve(__dirname,'../..');
const proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-fast-track-cutover-proposal-65dda732-7c6e-403f-9a44-692fa111282b');
const baselineDirectory=join(root,'artifacts/step14b/adaptive-baseline-82555f06-9ea2-48b0-bf3f-bae216d05489');
const permissionPath=join(root,'artifacts/step14b/adaptive-release-permissions-e037d282-dc83-4bc2-ad1f-20e9396558ef/evidence.json');
const budgetDirectory=join(root,'artifacts/step14b/budget-readiness-f5f904af-a36c-4c70-98ce-b03dbab22e16');
const expected={
 approvalId:'ADAPTIVE-FAST-TRACK-CUTOVER-20261001185454',
 manifestHash:'sha256:03fd59153b5402f9b70d781f125e4ac257702aaf4a75237c0ada3e88d8e22f42',
 packetHash:'sha256:55b69167695be62a123941f350e2278e51ef3346a65c58076f3ca922f33f881a',
 sourceInventoryHash:'sha256:e104b56d0d41a59fb240e5b2f22ebe8cd8c69942631287e520e7759de130fdb0',
 permissionReadbackHash:'sha256:d292536de38ae18490ab5b268c5b81ef669a6c8ed9a3a606a6b1407c4ce08839',
 executionHash:'sha256:8369b4715ea431f3d031fee5ea9d5a2d363730ef4fd6b71b52497a7bd2473c6a',
 resumeExecutionHash:'sha256:9b6001db191369f83398bf147b4d26725642cdf34d1f1ea55ca2fde7f9a6dc61',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const;
const readJson=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const label=process.argv[2];assert(label==='preflight'||label==='apply'||label==='resume');
const fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json');
const packet=readJson(packetPath),proposal=readJson(proposalPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
assert.deepEqual(packet.run.phases,['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,12);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,1);
const sourceInventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))]));
assert.equal(releaseHash(sourceInventory),expected.sourceInventoryHash,'approved source inventory changed');

const baseline=readJson(join(baselineDirectory,'complete.json')),
 execution=readJson(join(baselineDirectory,'ExecutionPlane-live-template-hash.json')),
 control=readJson(join(baselineDirectory,'ControlPlane-live-template-hash.json'));
assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);assert.equal(baseline.inspectedWorkflowsIdle,true);
assert.equal(execution.sha256,(label==='resume'?expected.resumeExecutionHash:expected.executionHash).slice(7));assert.equal(control.sha256,expected.controlHash.slice(7));
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'],expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'],expected.controlHash);
for(const status of ['RUNNING','PENDING'])assert.deepEqual(readJson(join(baselineDirectory,`ecs-${status}.json`)).taskArns,[]);
const workflowEvidence=readdirSync(baselineDirectory).filter(name=>name.endsWith('-running.json'));
assert.equal(workflowEvidence.length,8);for(const name of workflowEvidence)assert.deepEqual(readJson(join(baselineDirectory,name)).executions,[]);
const permission=readJson(permissionPath);assert.equal(permission.readOnly,true);assert.equal(permission.permissionReadbackHash,expected.permissionReadbackHash);
const budget=readJson(join(budgetDirectory,'complete.json'));assert.equal(budget.readOnly,true);assert.equal(budget.launchAuthorized,false);
assert.equal(budget.summaries.find((row:any)=>row.validated.scope==='account').validated.limitMicroUsd,20_000_000);
assert.equal(budget.summaries.find((row:any)=>row.validated.scope==='dev').validated.limitMicroUsd,8_000_000);
const now=Math.floor(Date.now()/1000),baselineAt=Math.floor(Date.parse(baseline.completedAt)/1000),
 permissionAt=Math.floor(Date.parse(permission.observedAt)/1000),budgetAt=Math.floor(Date.parse(budget.observedAt)/1000);
for(const [name,at,maxAge] of [['baseline',baselineAt,900],['permissions',permissionAt,900],['budgets',budgetAt,900]] as const)
 assert(now>=at&&now-at<=maxAge,`${name} evidence is stale`);
const approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,manifestHash:expected.manifestHash,
 issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');const approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
if(existsSync(approvalPath))assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);else writeFileSync(approvalPath,approvalRaw,{flag:'wx'});
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases??adaptiveReleasePhases,external:packet.run.externalDependencies??{},
 ...(packet.run.historicalDependencies?{historical:packet.run.historicalDependencies}:{}),
 ...(packet.run.inProgressAdoptions?{adoptions:packet.run.inProgressAdoptions}:{}),
 ...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})});
const quiescence={baseline:{completedAt:baseline.completedAt,calls:baseline.calls,knownStateMachines:baseline.knownStateMachines},
 stacks:{execution:label==='resume'?expected.resumeExecutionHash:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},
 workflows:Object.fromEntries(workflowEvidence.sort().map(name=>[name,[]]))};
const adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,expiresAt:now+300,groupHash,
 permissionReadbackHash:expected.permissionReadbackHash,financialEvidenceHash:releaseHash(budget),quiescenceEvidenceHash:releaseHash(quiescence),
 adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),tasksIdle:true,workflowsIdle:true,
 scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
const authorityLabel=label==='resume'?'resume-iam-network':label,
 readinessPath=join(proposalDirectory,`readiness-${authorityLabel}.json`),authorityPath=join(proposalDirectory,`authority-${authorityLabel}.json`);
writeFileSync(readinessPath,JSON.stringify(readiness)+'\n',{flag:'wx'});
writeFileSync(authorityPath,JSON.stringify({schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),
 approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
 baselineDirectory:baselineDirectory.slice(root.length+1).replaceAll('\\','/'),permissionPath:permissionPath.slice(root.length+1).replaceAll('\\','/'),
 budgetPath:join(budgetDirectory,'complete.json').slice(root.length+1).replaceAll('\\','/'),readiness,awsCalls:0,awsWrites:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_FAST_TRACK_AUTHORITY',label,approvalPath,readinessPath,authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash},null,2));
