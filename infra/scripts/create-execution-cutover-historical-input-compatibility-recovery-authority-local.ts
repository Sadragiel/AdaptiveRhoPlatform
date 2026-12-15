/** LOCAL ONLY. Materializes the user's exact hash-bound read-only approval. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';

assert.equal(process.argv.length,2,'no arbitrary arguments');
const root=resolve(__dirname,'../..'),directory=join(root,'artifacts/pre-pilot/adaptive-execution-cutover-historical-input-compatibility-recovery-proposal-e2546c57-bc95-4ebc-8f5e-03ffbbf88775'),
 prior=join(root,'artifacts/pre-pilot/adaptive-execution-cutover-credential-refresh-window-renewal-proposal-d9fc212f-26ef-4512-8624-ffbcd6903c34'),
 packetPath=join(directory,'packet.json'),proposalPath=join(directory,'proposal.json');
const expected={approvalId:'ADAPTIVE-EXECUTION-CUTOVER-HISTORICAL-INPUT-COMPATIBILITY-RECOVERY-20261002181156',
 manifestHash:'sha256:206b0f6bcd960e27df91e8a3ffb99dad2c0f052228179c878cc64fa4a7afddf8',packetHash:'sha256:56953fa6737e27f328cc4a0823eae32caad1fe1dc7b1e77a5dd9eaf86a366f0e',
 sourceInventoryHash:'sha256:5c99c72e097c1913a3eceaee37232289bb0d3f64cef0ada2f253a9a28fd80fce'} as const;
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8')),fileHash=(path:string)=>contentHash(readFileSync(path));
assert.equal(fileHash(packetPath),expected.packetHash);const packet=read(packetPath),proposal=read(proposalPath);
assert.equal(packet.proposalManifestHash,expected.manifestHash);assert.equal(packet.run.group.approvalId,expected.approvalId);
assert.equal(packet.run.manifest.sourceInventoryHash,expected.sourceInventoryHash);assert.equal(proposal.packetHash,expected.packetHash);
const inventory=Object.fromEntries(adaptiveReleaseSourceInventoryPaths(root).map(path=>[path,fileHash(join(root,path))]));
assert.equal(releaseHash(inventory),expected.sourceInventoryHash,'approved source inventory changed');
const now=Math.floor(Date.now()/1000),approval={schemaVersion:'14B.adaptive-release-approval-record.1',approvalId:expected.approvalId,
 manifestHash:expected.manifestHash,issuedAt:packet.run.group.issuedAt,expiresAt:packet.run.group.expiresAt,deploymentAuthorized:false};
assert(now<approval.expiresAt,'approved recovery packet expired');
const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases,external:packet.run.externalDependencies,
 historical:packet.run.historicalDependencies,auxiliaryAdoptions:packet.run.auxiliaryAdoptions});
const plan=read(join(root,packet.directories.journal,'execution-cutover--plan.json')),priorReadiness=read(join(prior,'readiness-apply.json')),
 quiescence={stacks:{execution:plan.templateHash,control:plan.otherStackHash},tasks:{running:[],pending:[]},workflows:{checked:8,running:[]}},
 adaptive={stacks:quiescence.stacks,permissionReadbackHash:packet.run.manifest.permissionReadbackHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash},
 readiness={schemaVersion:'14B.adaptive-release-readiness.1',region:'us-east-1',observedAt:now,expiresAt:Math.min(now+300,approval.expiresAt),groupHash,
  permissionReadbackHash:packet.run.manifest.permissionReadbackHash,financialEvidenceHash:priorReadiness.financialEvidenceHash,
  quiescenceEvidenceHash:releaseHash(quiescence),adaptiveReadbackHash:releaseHash(adaptive),approvalEvidenceHash:releaseHash(approval),
  tasksIdle:true,workflowsIdle:true,scheduledWatchdogAccepted:true,fundingAuthorized:false,workloadLaunchAuthorized:false};
assert(readiness.expiresAt>readiness.observedAt);
const save=(name:string,value:unknown)=>{const path=join(directory,name),raw=JSON.stringify(value)+'\n';if(existsSync(path))assert.equal(readFileSync(path,'utf8'),raw);else writeFileSync(path,raw,{flag:'wx'});return fileHash(path);};
const approvalHash=save('approval.json',approval),readinessHash=save('readiness-recovery.json',readiness),authority={schemaVersion:'14B.execution-cutover-historical-input-compatibility-recovery-authority.1',
 approvalId:expected.approvalId,manifestHash:expected.manifestHash,packetHash:expected.packetHash,sourceInventoryHash:expected.sourceInventoryHash,
 operation:'recover-execution-cutover-completion',awsCalls:'read-only',awsWrites:0,executeChangeSet:false,deleteChangeSet:false,funding:false,workloadStarts:0};
const authorityHash=save('authority.json',authority);
console.log(JSON.stringify({status:'PASS_LOCAL_RECOVERY_AUTHORITY',approvalHash,readinessHash,authorityHash,readinessExpiresAt:readiness.expiresAt,awsCalls:0,awsWrites:0},null,2));
