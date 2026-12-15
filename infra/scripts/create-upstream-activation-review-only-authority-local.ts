/** LOCAL ONLY. Binds the exact user-approved one-phase review-only adoption.
 * It performs no AWS calls and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,5,'usage: <baseline-directory> <permission-evidence.json> <budget-directory>');
const [baselineArg,permissionArg,budgetArg]=process.argv.slice(2),root=resolve(__dirname,'../..'),step14b=join(root,'artifacts/step14b'),
 proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-upstream-activation-review-only-adoption-proposal-0a5b0709-5fee-4f83-90d1-d6840999ff70');
assert.match(basename(baselineArg),/^adaptive-baseline-[a-f0-9-]{36}$/);assert.match(permissionArg,/^adaptive-release-permissions-[a-f0-9-]{36}[\\/]evidence\.json$/);
assert.match(basename(budgetArg),/^budget-readiness-[a-f0-9-]{36}$/);
const expected={approvalId:'ADAPTIVE-UPSTREAM-ACTIVATION-REVIEW-ONLY-ADOPTION-20261005103534',
 manifestHash:'sha256:f18a96bf5f921b38697629f257e54e8dbbb84169cc00e7e37269dfaf2d6b141d',
 packetHash:'sha256:8602cf499f37cca79afb510225d06102b8feaa474819b01a2a01567b19112c65',
 proposalHash:'sha256:21ce249ae33235b6e416cfcde4ecc82f31843045a1d8b0dd9e103499e5572a79',
 sourceInventoryHash:'sha256:9d42c65716ddedb6440772924398c430cb3693844bc72d7c774bcff48238eac5',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 diagnosticEvidenceHash:'sha256:4886641f1acbacc85cfa9d7b6eb3572f5479c03541a2b8a410c1da2800b0a405',
 executionHash:'sha256:5f3457607e9836c5840f6f025ca40de939d1c6b21ef8bf30bbd11557eb6e53c3',
 controlHash:'sha256:58957423030770655c9175bb9e134e980a5fa3d5e6395e7a551b15fe1f210445'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>contentHash(readFileSync(path));
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),packet=read(packetPath),proposal=read(proposalPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(fileHash(proposalPath),expected.proposalHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);assert.deepEqual(packet.run.phases,['upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,3);assert.equal(proposal.effects.effectiveMaximumCloudFormationWrites,1);
assert.equal(proposal.effects.maximumAuxiliaryWrites,1);assert.equal(proposal.effects.launchCapsule,'at-most-one-new-immutable-publication-for-renewed-service-window');
assert.equal(proposal.diagnosticEvidenceHash,expected.diagnosticEvidenceHash);assert.equal(proposal.existingChangeSet,'step14b-upstream-activation-37e1615054bd812be068a284e77c5426');
assert.equal(proposal.repeatedOperations.publishTemplate,false);assert.equal(proposal.repeatedOperations.createChangeSet,false);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,fileHash(join(root,path))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');

const baselineDirectory=join(step14b,baselineArg),permissionPath=join(step14b,permissionArg),budgetDirectory=join(step14b,budgetArg),
 baseline=read(join(baselineDirectory,'complete.json')),permission=read(permissionPath),budget=read(join(budgetDirectory,'complete.json'));
assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);assert.equal(baseline.inspectedWorkflowsIdle,true);
assert.equal(permission.readOnly,true);assert.equal(permission.permissionReadbackHash,expected.permissionReadbackHash);
assert.equal(budget.readOnly,true);assert.equal(budget.launchAuthorized,false);assert.equal(budget.fullCostWorksheetComplete,false);
assert.equal('sha256:'+read(join(baselineDirectory,'ExecutionPlane-live-template-hash.json')).sha256,expected.executionHash);
assert.equal('sha256:'+read(join(baselineDirectory,'ControlPlane-live-template-hash.json')).sha256,expected.controlHash);
for(const status of ['RUNNING','PENDING'])assert.deepEqual(read(join(baselineDirectory,`ecs-${status}.json`)).taskArns,[]);
const now=Math.floor(Date.now()/1000),fresh=(label:string,value:string)=>{const at=Math.floor(Date.parse(value)/1000);assert(now>=at&&now-at<=900,`${label} evidence is stale`);return at;};
fresh('baseline',baseline.completedAt);fresh('permissions',permission.observedAt);fresh('budgets',budget.observedAt);
const approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,manifestHash:expected.manifestHash,
 issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');assert(now<packet.milestones.specification.deadline,'service window expired');
const save=(name:string,value:unknown)=>{const path=join(proposalDirectory,name),raw=JSON.stringify(value,null,name==='authority-apply.json'?2:0)+'\n';
 if(existsSync(path))assert.equal(readFileSync(path,'utf8'),raw);else writeFileSync(path,raw,{flag:'wx'});return path;};
const approvalPath=save('approval.json',approval),groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,adoptions:packet.run.inProgressAdoptions,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const quiescence={stacks:{execution:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}},
 adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash},
 readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,
  permissionReadbackHash:expected.permissionReadbackHash,financialEvidenceHash:releaseHash(budget),quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),
  approvalEvidenceHash:releaseHash(approval),tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
assert(readiness.expiresAt>readiness.observedAt,'insufficient readiness window');
const readinessPath=save('readiness-apply2.json',readiness),authorityPath=save('authority-apply2.json',{schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),
 approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,diagnosticEvidenceHash:expected.diagnosticEvidenceHash,
 readiness,awsCalls:0,awsWrites:0});
console.log(JSON.stringify({status:'PASS_LOCAL_UPSTREAM_ACTIVATION_REVIEW_ONLY_AUTHORITY',approvalPath,readinessPath,authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
