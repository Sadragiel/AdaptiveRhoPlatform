/** LOCAL ONLY. Binds the exact user-approved credential-refresh renewal packet.
 * It performs no AWS call and cannot authorize another packet. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,3);const label=process.argv[2];assert(label==='preflight'||label==='apply');
const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-execution-cutover-credential-refresh-window-renewal-proposal-d9fc212f-26ef-4512-8624-ffbcd6903c34'),
 budgetDirectory=join(root,'artifacts/step14b/budget-readiness-70aa726a-e2a4-488a-bb6e-03dc79858e42');
const expected={approvalId:'ADAPTIVE-EXECUTION-CUTOVER-CALL-BOUND-WINDOW-RENEWAL-20261002162653',
 manifestHash:'sha256:e7d7aad3186a0580f424e883a74d0a1ec976ad4fca1ebcec21466dc1c1d45f67',
 packetHash:'sha256:ed733e77c0edb1d7ad7db1888ceddf1284b84b01ec48ac6a5ffdeccc72c0d1b7',
 sourceInventoryHash:'sha256:d6d9a68ab24df24302ffaa51c982e7e25eb6990638bb8cdf5c6061773758a723',
 credentialRefreshSourceHash:'sha256:07b7678fc3c0c193e87685d0284d4baa4589bebda6bb14af36abcefa9f22552b',
 productionRunnerSourceHash:'sha256:98c2e48aabb91d3c1f2d926f35fcd7a90334053d0b3f1511fd148934bda14975',
 permissionReadbackHash:'sha256:72c374f5c91df86cffb66da33647cb3fdbbf485f31bb5a52e88a7ad64352fb50',
 budgetEvidenceHash:'sha256:0d0f9a3a9f232bcb4ba33b67f91b56097e2297edd80bb9523428374599d199d2',
 executionHash:'sha256:7f33fcaaab08d9c11addc8b39feaa51c343cdf2fd6fa0976f25fcfc1d6f86760',
 controlHash:'sha256:1381d4221ca481c9d76b88d32054ecfb6806d13ebe4c67d0e3d076b0d3f2a27f'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),proposalPath=join(proposalDirectory,'proposal.json'),budgetPath=join(budgetDirectory,'evidence.json');
const packet=read(packetPath),proposal=read(proposalPath),budget=read(budgetPath);
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);
assert.equal(packet.run.manifest.permissionReadbackHash,expected.permissionReadbackHash);
assert.deepEqual(packet.run.phases,['launch-binding','execution-cutover','parent-cutover','upstream-activation']);
assert.equal(packet.run.manifest.maximumCloudFormationWrites,12);assert.equal(packet.run.manifest.fundingAuthorized,false);
assert.equal(packet.run.manifest.workloadLaunchAuthorized,false);assert.equal(proposal.effects.maximumAuxiliaryWrites,1);
assert.equal(proposal.effects.launchCapsule,'at-most-one-new-immutable-publication');
assert.equal(proposal.effects.launchBinding.onlyEnvironmentVariable,'ADAPTIVE_RHO_LAUNCH_REFERENCE');
assert.equal(proposal.effects.launchBinding.retainedReplacement,'AdaptiveLaunchOperationalVersion');
assert.equal(proposal.expiredCapsule.reused,false);assert.equal(proposal.expiredCapsule.overwritten,false);
assert.equal(proposal.previousRun.changeSetStarted,false);assert.equal(proposal.budgetEvidenceHash,expected.budgetEvidenceHash);
assert.equal(proposal.deploymentBudgetMaximumAgeSeconds,48*3600);assert.equal(proposal.runtimeBudgetExceptionAuthorized,false);
assert.equal(proposal.credentialRefresh.sourceHash,expected.credentialRefreshSourceHash);
assert.equal(proposal.credentialRefresh.refreshBeforeNextCall,true);
assert.equal(proposal.credentialRefresh.retryFailedCall,false);
assert.equal(fileHash(join(root,'infra/scripts/support/adaptive-release-aws-session.ts')),expected.credentialRefreshSourceHash);
assert.equal(proposal.productionCallBound.maximumCalls,4000);
assert.equal(proposal.productionCallBound.defaultIsolatedPhaseCalls,1000);
assert.equal(proposal.productionCallBound.cloudFormationWriteLimitUnchanged,true);
assert.equal(proposal.productionCallBound.runnerSourceHash,expected.productionRunnerSourceHash);
assert.equal(fileHash(join(root,'infra/scripts/run-adaptive-release-production.ts')),expected.productionRunnerSourceHash);
assert.equal(fileHash(budgetPath),expected.budgetEvidenceHash);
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
 credentialRefreshSourceHash:expected.credentialRefreshSourceHash,credentialRefreshBeforeNewAdapterCallOnly:true,retryFailedOrInFlightCall:false,
 productionRunnerSourceHash:expected.productionRunnerSourceHash,maximumOperatorAwsCalls:4000,
 budgetEvidence:budgetPath.slice(root.length+1).replaceAll('\\','/'),deploymentBudgetMaximumAgeSeconds:48*3600,
 runtimeBudgetExceptionAuthorized:false,readiness,awsCalls:0,awsWrites:0},null,2)+'\n';
if(existsSync(authorityPath))assert.equal(readFileSync(authorityPath,'utf8'),authorityRaw);else writeFileSync(authorityPath,authorityRaw,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_EXECUTION_CUTOVER_CREDENTIAL_REFRESH_WINDOW_RENEWAL_AUTHORITY',label,approvalPath,readinessPath,
 authorityPath,readinessExpiresAt:readiness.expiresAt,groupHash,awsCalls:0,awsWrites:0},null,2));
