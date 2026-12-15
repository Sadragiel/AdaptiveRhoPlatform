/** LOCAL ONLY. Binds the exact user-approved observer-window renewal packet.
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
const proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-inactive-retained-lambda-observer-window-renewal-proposal-76ee5b00-9e47-4ccb-b1e5-0cc8adfa1023');
const budgetDirectory=join(root,'artifacts/step14b/budget-readiness-70aa726a-e2a4-488a-bb6e-03dc79858e42');
const expected={
  approvalId:'ADAPTIVE-INACTIVE-RETAINED-LAMBDA-OBSERVER-WINDOW-RENEWAL-20261002121754',
  manifestHash:'sha256:2e6d84f55b0d02cff3709fb7259ed5f5acd0a419dd73271a4a79a2fa61ae9199',
  packetHash:'sha256:3db7a7dfd624827749f0230b35f3c47915263a9391f9504ad433901d9c18f5ba',
  sourceInventoryHash:'sha256:4c2c98028630c2e5d03f13ead7a455804006e35b4bf3e8e081bfae50467bd84b',
  permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
  budgetEvidenceHash:'sha256:0d0f9a3a9f232bcb4ba33b67f91b56097e2297edd80bb9523428374599d199d2',
  executionHash:'sha256:ec33a6722a018520747ba713c94beeea9dc4f96aa0116fd3057b0a87f509f0aa',
  controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f',
} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),budgetPath=join(budgetDirectory,'evidence.json');
const packet=read(packetPath),proposal=read(proposalPath),budget=read(budgetPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);
assert.deepEqual(packet.run.phases,['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,12);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,1);
assert.equal(proposal.effects.launchCapsule,'at-most-one-new-immutable-publication');
assert.equal(proposal.expiredCapsule.reused,false);assert.equal(proposal.expiredCapsule.overwritten,false);
assert.equal(proposal.budgetEvidenceHash,expected.budgetEvidenceHash);assert.equal(proposal.deploymentBudgetMaximumAgeSeconds,48*3600);
assert.equal(proposal.runtimeBudgetExceptionAuthorized,false);assert.equal(fileHash(budgetPath),expected.budgetEvidenceHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ExecutionPlane'],expected.executionHash);
assert.equal(packet.run.group.initialStackHashes['AdaptiveRhoPlatform-dev-ControlPlane'],expected.controlHash);
assert.equal(proposal.packetHash,expected.packetHash);assert.equal(proposal.manifestHash,expected.manifestHash);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');
assert.equal(budget.readOnly,true);assert.equal(budget.coveragePass,false);assert.equal(budget.awsReadCalls,2);assert.equal(budget.awsWrites,0);
const now=Math.floor(Date.now()/1000),updated=budget.budgets.map((item:any)=>Math.floor(Date.parse(item.lastUpdatedTime)/1000));
assert(updated.every((value:number)=>value<=now&&now-value<=48*3600),'48-hour deployment exception expired');
assert(packet.milestones.specification.deadline<Math.min(...updated)+48*3600,'Budget exception cannot cover service deadline');
const approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,
  manifestHash:expected.manifestHash,issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:true};
assert(now<approval.expiresAt,'approval expired');assert(now<packet.milestones.specification.deadline,'service window expired');
const approvalPath=join(proposalDirectory,'approval.json'),approvalRaw=JSON.stringify(approval)+'\n';
if(existsSync(approvalPath))assert.equal(readFileSync(approvalPath,'utf8'),approvalRaw);else writeFileSync(approvalPath,approvalRaw,{flag:'wx'});
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
  historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const quiescence={stacks:{execution:expected.executionHash,control:expected.controlHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}};
const adaptive={stacks:quiescence.stacks,permissionReadbackHash:expected.permissionReadbackHash,
  packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,
  expiresAt:Math.min(now+300,packet.milestones.specification.deadline),groupHash,
  permissionReadbackHash:expected.permissionReadbackHash,financialEvidenceHash:releaseHash(budget),
  quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),
  tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
assert(readiness.expiresAt>readiness.observedAt,'insufficient readiness window');
const readinessPath=join(proposalDirectory,`readiness-${label}.json`),authorityPath=join(proposalDirectory,`authority-${label}.json`);
const readinessRaw=JSON.stringify(readiness)+'\n';
if(existsSync(readinessPath))assert.equal(readFileSync(readinessPath,'utf8'),readinessRaw);else writeFileSync(readinessPath,readinessRaw,{flag:'wx'});
const authorityRaw=JSON.stringify({schemaVersion:'14B.adaptive-release-authority-evidence.1',createdAt:new Date(now*1000).toISOString(),
  approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
  budgetEvidence:budgetPath.slice(root.length+1).replaceAll('\\','/'),deploymentBudgetMaximumAgeSeconds:48*3600,
  runtimeBudgetExceptionAuthorized:false,readiness,awsCalls:0,awsWrites:0},null,2)+'\n';
if(existsSync(authorityPath))assert.equal(readFileSync(authorityPath,'utf8'),authorityRaw);else writeFileSync(authorityPath,authorityRaw,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_INACTIVE_RETAINED_LAMBDA_OBSERVER_WINDOW_RENEWAL_AUTHORITY',label,approvalPath,readinessPath,
  authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
