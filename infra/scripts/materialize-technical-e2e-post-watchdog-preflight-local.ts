/** LOCAL ONLY. Binds the independent fresh read-only AWS captures to one
 * immutable proposal input. It performs no AWS call and grants no authority. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {technicalE2eSourceInventoryPaths} from './support/technical-e2e-source-inventory.js';

assert.equal(process.argv.length,6,'usage: <baseline> <permission-evidence> <budget> <routing>');
const [baselineDirectory,permissionEvidence,budgetDirectory,routingDirectory]=process.argv.slice(2),root=resolve(__dirname,'../..');
for(const value of [baselineDirectory,permissionEvidence,budgetDirectory,routingDirectory])assert(!value.includes('..')&&!value.includes('\\')&&!value.startsWith('/'));
assert.match(basename(baselineDirectory),/^adaptive-baseline-[a-f0-9-]{36}$/);
assert.match(permissionEvidence,/^artifacts\/step14b\/adaptive-release-permissions-[a-f0-9-]{36}\/evidence\.json$/);
assert.match(basename(budgetDirectory),/^budget-readiness-[a-f0-9-]{36}$/);
assert.match(basename(routingDirectory),/^technical-e2e-routing-[a-f0-9-]{36}$/);
const read=(path:string)=>JSON.parse(readFileSync(join(root,path),'utf8')),
 baseline=read(baselineDirectory+'/complete.json'),permission=read(permissionEvidence),budget=read(budgetDirectory+'/complete.json'),routing=read(routingDirectory+'/complete.json'),
 watchdogPath='artifacts/step14b/adaptive-watchdog-lambda-single-manifest-recovery-live-20261008140848/10-completion.json',watchdog=read(watchdogPath),
 inventory=Object.fromEntries(technicalE2eSourceInventoryPaths(root).map(path=>[path,contentHash(readFileSync(join(root,path)))])),sourceInventoryHash=releaseHash(inventory);
assert.equal(baseline.readOnly,true);assert.equal(baseline.inspectedClusterIdle,true);assert.equal(baseline.inspectedWorkflowsIdle,true);
assert.equal(permission.readOnly,true);assert.equal(permission.deploymentAuthorized,false);assert.equal(permission.fundingAuthorized,false);assert.equal(permission.workloadLaunchAuthorized,false);
assert.equal(budget.readOnly,true);assert.equal(budget.launchAuthorized,false);assert.equal(routing.readOnly,true);assert.equal(routing.awsWrites,0);
assert.equal(routing.bindingDigest,'sha256:48c55cc9f91fbd11ec709bbd6cb9291da5da73f5526e203a5c317a4836a2f6af');
assert.equal(watchdog.stackStatus,'UPDATE_COMPLETE');assert.equal(watchdog.scheduledInvocationVerified,true);assert.equal(watchdog.registeredHostFailureAbsent,true);
const evidence={schemaVersion:'14B.technical-e2e-post-watchdog-preflight.1',observedAt:new Date().toISOString(),baselineDirectory,permissionEvidence,budgetDirectory,routingDirectory,
 sourceInventoryHash,watchdogCompletionHash:releaseHash(watchdog),result:'PASS_READ_ONLY',awsWrites:0,pendingPacketResumed:false,pendingIntentAcknowledged:false},
 out=join(root,'artifacts/pre-pilot','technical-e2e-post-watchdog-preflight-'+randomUUID());
mkdirSync(out);writeFileSync(join(out,'evidence.json'),JSON.stringify(evidence)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_TECHNICAL_E2E_POST_WATCHDOG_PREFLIGHT',directory:relative(root,out).replaceAll('\\','/'),evidenceHash:releaseHash(evidence),sourceInventoryHash,awsCalls:0,awsWrites:0},null,2));
