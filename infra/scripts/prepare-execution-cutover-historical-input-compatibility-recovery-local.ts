/** LOCAL ONLY. Builds a read-only completion-recovery packet for one exact
 * historical execution-cutover input after the volatile-metadata repair. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseStaticBoundary,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket} from './support/adaptive-release-execution-packet.js';
import {adaptiveReleaseSourceInventoryPaths} from './support/adaptive-release-source-inventory.js';
import {AdaptiveReleaseInputStore} from './support/adaptive-release-input-store.js';
import {composeAdaptiveExecutionCutoverRelease,verifyExecutionCutoverHistoricalInputCompatibility,type ExecutionCutoverReleaseInput} from './support/adaptive-execution-cutover-ports.js';

assert.equal(process.argv.length,2,'no arbitrary arguments');
const root=resolve(__dirname,'../..'),priorDirectory='artifacts/pre-pilot/adaptive-execution-cutover-credential-refresh-window-renewal-proposal-d9fc212f-26ef-4512-8624-ffbcd6903c34',
 liveDirectory='artifacts/pre-pilot/adaptive-release-live-adaptive-execution-cutover-call-bound-window-renewal-20261002162653',
 priorPacketPath=join(root,priorDirectory,'packet.json'),journalDirectory=join(root,liveDirectory,'journal'),inputDirectory=join(root,liveDirectory,'inputs');
const expected={priorPacketHash:'sha256:ed733e77c0edb1d7ad7db1888ceddf1284b84b01ec48ac6a5ffdeccc72c0d1b7',
 historicalInputHash:'sha256:3d9f70d7e38c1de5a662682d7a5f5cc0c6c74c6ca7d254cc753d637727732302',
 normalizedInputHash:'sha256:140f33aea9b9ba1ba4c3039b3b51b6dfdb29594078ff6b2c1d379280e2690460'} as const;
const bytes=(path:string)=>readFileSync(path),read=(path:string)=>JSON.parse(bytes(path).toString('utf8')),
 fileHash=(path:string)=>contentHash(bytes(path)),canonical=(value:unknown)=>JSON.stringify(value);
assert.equal(fileHash(priorPacketPath),expected.priorPacketHash,'source packet changed');
const prior=validateAdaptiveReleaseExecutionPacket(read(priorPacketPath) as AdaptiveReleaseExecutionPacket),
 plan=read(join(journalDirectory,'execution-cutover--plan.json')),createIntent=read(join(journalDirectory,'execution-cutover--create-change-set-intent.json')),
 createAck=read(join(journalDirectory,'execution-cutover--create-change-set-ack.json')),executeIntent=read(join(journalDirectory,'execution-cutover--execute-change-set-intent.json')),
 executeAck=read(join(journalDirectory,'execution-cutover--execute-change-set-ack.json')),review=read(join(journalDirectory,'execution-cutover--review.json'));
assert.equal(plan.phase,'execution-cutover');assert.equal(plan.inputHash,expected.historicalInputHash);const planHash=releaseHash(plan);
for(const value of [createIntent,executeIntent])assert.equal(value.planHash,planHash,'intent/plan chain changed');
assert.equal(createAck.intentHash,releaseHash(createIntent));assert.equal(executeAck.intentHash,releaseHash(executeIntent));
for(const key of ['templateHash','baselineHash','otherStackHash','reviewedEffectsHash'])assert.equal(review[key],plan[key],`review/plan ${key} changed`);
assert.equal(review.available,true);assert.equal(review.standardAndDetailedAccepted,true);
assert(!existsSync(join(journalDirectory,'execution-cutover--complete.json')),'execution-cutover completion already exists');
for(const phase of ['parent-cutover','upstream-activation'])assert(!existsSync(join(journalDirectory,phase+'--plan.json'))&&!existsSync(join(journalDirectory,phase+'--complete.json')),'later phase already started');
const inputFile=join(inputDirectory,`execution-cutover-${expected.historicalInputHash.slice(7)}.json`),info=lstatSync(inputFile);
assert(info.isFile()&&!info.isSymbolicLink());assert.equal(read(inputFile).inputHash,expected.historicalInputHash);
const compatibility={historicalInputHash:expected.historicalInputHash,normalizedInputHash:expected.normalizedInputHash},
 historical=new AdaptiveReleaseInputStore(inputDirectory).loadExecutionCutoverCompletionRecovery(plan.inputHash,prior.account,compatibility) as ExecutionCutoverReleaseInput,
 normalized=composeAdaptiveExecutionCutoverRelease(historical);
verifyExecutionCutoverHistoricalInputCompatibility(plan,historical,normalized,compatibility);
assert.equal(normalized.templateHash,plan.templateHash);assert.equal(normalized.baselineHash,plan.baselineHash);
assert.equal(releaseHash(normalized.input.other),plan.otherStackHash);assert.equal(normalized.reviewedEffectsHash,plan.reviewedEffectsHash);

const now=Math.floor(Date.now()/1000),expiresAt=now+10800,
 approvalId='ADAPTIVE-EXECUTION-CUTOVER-HISTORICAL-INPUT-COMPATIBILITY-RECOVERY-'+new Date(now*1000).toISOString().replace(/[-:TZ.]/g,'').slice(0,14),
 packet=structuredClone(prior),sources=adaptiveReleaseSourceInventoryPaths(root),sourceInventory=Object.fromEntries(sources.map(path=>[path,fileHash(join(root,path))])),
 sourceInventoryHash=releaseHash(sourceInventory);
packet.run.group={...packet.run.group,approvalId,issuedAt:now,expiresAt};
packet.run.manifest={...packet.run.manifest,sourceInventoryHash};
packet.run.manifest.staticInputHash=releaseHash(adaptiveReleaseStaticBoundary(packet));
const manifestHash=releaseHash(packet.run.manifest);packet.run.group.approvedInventoryHash=manifestHash;packet.proposalManifestHash=manifestHash;
validateAdaptiveReleaseExecutionPacket(packet);
const packetRaw=canonical(packet)+'\n',packetHash=contentHash(Buffer.from(packetRaw)),out=join(root,'artifacts/pre-pilot','adaptive-execution-cutover-historical-input-compatibility-recovery-proposal-'+randomUUID());
mkdirSync(out,{recursive:true});writeFileSync(join(out,'packet.json'),packetRaw,{flag:'wx'});
const proposal={schemaVersion:'14B.execution-cutover-historical-input-compatibility-recovery-proposal.1',createdAt:new Date(now*1000).toISOString(),
 approvalId,manifest:packet.run.manifest,manifestHash,packetHash,sourceInventory,sourceInventoryHash,approvalExpiresAt:new Date(expiresAt*1000).toISOString(),
 exactHistoricalInput:{path:relative(root,inputFile).replaceAll('\\','/'),fileHash:fileHash(inputFile),inputHash:expected.historicalInputHash,normalizedInputHash:expected.normalizedInputHash},
 immutableChain:{planHash,createIntentHash:releaseHash(createIntent),createAckHash:releaseHash(createAck),executeIntentHash:releaseHash(executeIntent),executeAckHash:releaseHash(executeAck),reviewHash:releaseHash(review)},
 scope:{operation:'recover-execution-cutover-completion',awsCalls:'read-only',awsWrites:0,cloudFormationWrites:0,executeChangeSet:false,deleteChangeSet:false,
  journalWrites:0,fundingWrites:0,workloadStarts:0,workflowStarts:0,lambdaInvocations:0,automaticRetries:false},
 ordinaryInputLoadWeakened:false,oldArtifactsModified:false,requiresExplicitUserApproval:true};
writeFileSync(join(out,'proposal.json'),JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS_LOCAL_EXECUTION_CUTOVER_HISTORICAL_INPUT_COMPATIBILITY_RECOVERY_PROPOSAL',directory:relative(root,out).replaceAll('\\','/'),
 approvalId,sourceInventoryHash,sourceInventoryEntries:sources.length,manifestHash,packetHash,proposalHash:fileHash(join(out,'proposal.json')),approvalExpiresAt:proposal.approvalExpiresAt,
 historicalInputHash:expected.historicalInputHash,normalizedInputHash:expected.normalizedInputHash,planHash,awsCalls:0,awsWrites:0},null,2));
