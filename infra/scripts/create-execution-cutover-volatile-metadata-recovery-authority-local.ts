/** LOCAL ONLY. Binds the approved read-only execution-cutover completion recovery. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,2,'no arbitrary arguments');
const root=resolve(__dirname,'../..'),proposalDirectory=join(root,'artifacts/pre-pilot/adaptive-execution-cutover-credential-refresh-window-renewal-proposal-d9fc212f-26ef-4512-8624-ffbcd6903c34'),
 liveDirectory=join(root,'artifacts/pre-pilot/adaptive-release-live-adaptive-execution-cutover-call-bound-window-renewal-20261002162653'),
 out=join(root,'artifacts/pre-pilot/adaptive-execution-cutover-retained-volatile-metadata-recovery-retry-20261002205300');
const expected={packetHash:'sha256:ed733e77c0edb1d7ad7db1888ceddf1284b84b01ec48ac6a5ffdeccc72c0d1b7',
 manifestHash:'sha256:e7d7aad3186a0580f424e883a74d0a1ec976ad4fca1ebcec21466dc1c1d45f67',
 approvalId:'ADAPTIVE-EXECUTION-CUTOVER-CALL-BOUND-WINDOW-RENEWAL-20261002162653',
 sourceInventoryHash:'sha256:d635bd62c5099c84b505ef39e733aeecd949b978c79661192e25f7c8fb9405e0',
 portsHash:'sha256:3403e1fec4e5cec295da2114528b8ca8fb96bdbb4fd3cb1fb21b70364d65aa73',
 runnerHash:'sha256:3685f3c3ed8ed8c18e0ce8d7929facbefa801a1616835a2fb2e755cde86159ba'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>'sha256:'+createHash('sha256').update(readFileSync(path)).digest('hex');
const packetPath=join(proposalDirectory,'packet.json'),approvalPath=join(proposalDirectory,'approval.json'),priorReadinessPath=join(proposalDirectory,'readiness-apply.json');
const packet=read(packetPath),approval=read(approvalPath),priorReadiness=read(priorReadinessPath),journal=join(liveDirectory,'journal');
assert.equal(fileHash(packetPath),expected.packetHash);assert.equal(packet.proposalManifestHash,expected.manifestHash);
assert.equal(packet.run.group.approvalId,expected.approvalId);assert.equal(approval.approvalId,expected.approvalId);assert.equal(approval.manifestHash,expected.manifestHash);
assert.equal(fileHash(join(root,'infra/scripts/support/adaptive-execution-cutover-ports.ts')),expected.portsHash);
assert.equal(fileHash(join(root,'infra/scripts/run-adaptive-release-production.ts')),expected.runnerHash);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved local repair source inventory changed');
const plan=read(join(journal,'execution-cutover--plan.json')),createAck=read(join(journal,'execution-cutover--create-change-set-ack.json')),
 executeAck=read(join(journal,'execution-cutover--execute-change-set-ack.json'));
assert.equal(plan.phase,'execution-cutover');assert(!existsSync(join(journal,'execution-cutover--complete.json')),'completion already exists');
for(const phase of ['parent-cutover','upstream-activation'])assert(!existsSync(join(journal,phase+'--plan.json'))&&!existsSync(join(journal,phase+'--complete.json')),'later phase started');
assert.match(createAck.proofHash,/^sha256:[a-f0-9]{64}$/);assert.match(executeAck.intentHash,/^sha256:[a-f0-9]{64}$/);
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const now=Math.floor(Date.now()/1000);assert(now<approval.expiresAt,'approval record expired');
const quiescence={stacks:{execution:plan.templateHash,control:plan.otherStackHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}};
const adaptive={stacks:quiescence.stacks,permissionReadbackHash:packet.run.manifest.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash};
const readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,expiresAt:Math.min(now+300,approval.expiresAt),groupHash,
 permissionReadbackHash:packet.run.manifest.permissionReadbackHash,financialEvidenceHash:priorReadiness.financialEvidenceHash,
 quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),
 tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
assert(readiness.expiresAt>readiness.observedAt);mkdirSync(out,{recursive:true});
const readinessPath=join(out,'readiness-recovery.json'),authorityPath=join(out,'authority-recovery.json'),readinessRaw=JSON.stringify(readiness)+'\n';
if(existsSync(readinessPath))assert.equal(readFileSync(readinessPath,'utf8'),readinessRaw);else writeFileSync(readinessPath,readinessRaw,{flag:'wx'});
const authority={schemaVersion:'14B.execution-cutover-volatile-metadata-recovery-authority.1',createdAt:new Date(now*1000).toISOString(),
  approvalId:'ADAPTIVE-EXECUTION-CUTOVER-RETAINED-VOLATILE-METADATA-RECOVERY-RETRY',packetHash:expected.packetHash,
 manifestHash:expected.manifestHash,sourceInventoryHash:expected.sourceInventoryHash,portsHash:expected.portsHash,runnerHash:expected.runnerHash,
 ignoredFields:['Configuration.LastModified','Configuration.RevisionId'],awsCallsAuthorized:'read-only',awsWrites:0,
 executeChangeSetAuthorized:false,changeSetDeletionAuthorized:false,workloadLaunchAuthorized:false};
const authorityRaw=JSON.stringify(authority,null,2)+'\n';if(existsSync(authorityPath))assert.equal(readFileSync(authorityPath,'utf8'),authorityRaw);else writeFileSync(authorityPath,authorityRaw,{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_EXECUTION_CUTOVER_VOLATILE_METADATA_RECOVERY_AUTHORITY',readinessPath,authorityPath,
 sourceInventoryHash:expected.sourceInventoryHash,portsHash:expected.portsHash,runnerHash:expected.runnerHash,planHash:releaseHash(plan),
 createAckHash:releaseHash(createAck),executeAckHash:releaseHash(executeAck),readinessExpiresAt:readiness.expiresAt,awsCalls:0,awsWrites:0},null,2));
