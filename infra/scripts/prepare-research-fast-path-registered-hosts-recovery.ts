/** Local-only review-only continuation; never mutates AWS or prior artifacts. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const oldDir=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const stage=join(source,'step4-six-stage-execution-20261010/active-registered-hosts');
const out=join(source,'step4-active-registered-hosts-review-only-recovery-20261010');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const historicalBytes=readFileSync(join(oldDir,'packet.json'));
assert.equal(sha(historicalBytes),'sha256:12321fc79c24b47f6d88d0f2829e78432d33bade6aabcafea84ebd111c52e5ec');
const historical=JSON.parse(historicalBytes.toString('utf8'));
const exact=(name:string,digest:string)=>assert.equal(sha(readFileSync(join(stage,name))),digest,`${name} changed`);
const readbackSha='sha256:db5585cff5a7b13274f75898f6a714179fe39677aaa96d9d7a9884f5b12c4668';
const createSha='sha256:bae7f91fca86d2702d19332d8588024927df7400a065d875a081b9566ac66402';
const diagnosticSha='sha256:15c5ae9a4b8c2203284f0c2beaf8ba9af9d06ab670d64a80b214705417b9fa46';
exact('publish-readback.json',readbackSha);exact('create-ack.json',createSha);exact('diagnostic.json',diagnosticSha);
for(const name of ['review.json','recovery-review.json','execute-intent.json','execute-ack.json','completion.json'])
  assert(!existsSync(join(stage,name)),`historical ${name} exists`);
const pub=JSON.parse(readFileSync(join(stage,'publish-readback.json'),'utf8'));
const created=JSON.parse(readFileSync(join(stage,'create-ack.json'),'utf8'));
const diagnosis=JSON.parse(readFileSync(join(stage,'diagnostic.json'),'utf8'));
assert.equal(pub.hash,historical.afterTemplateSha256);
assert.equal(pub.versionId,'CrDWBK1E7Au.PCvbUcm30Wa.RlxFQbjT');
assert.equal(created.name,historical.changeSetName);
assert.equal(created.templateHash,historical.afterTemplateSha256);
assert.equal(diagnosis.changeSetName,historical.changeSetName);
assert.equal(diagnosis.packetSha256,sha(historicalBytes));
assert.equal(diagnosis.controllerSemanticEquality,true);
assert.equal(diagnosis.controllerContextEqualityOutsideDefinition,true);
assert.equal(diagnosis.controllerDefinitionHasIntrinsic,false);
assert.deepEqual(diagnosis.standard.map((x:any)=>x.logicalId).sort(),[
  ...Object.values(historical.addedVersionLogicalIds),
  'ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction'].sort());
assert.deepEqual(diagnosis.detailed.map((x:any)=>x.logicalId).sort(),[
  ...diagnosis.standard.map((x:any)=>x.logicalId),'AdaptiveControllerWorkflow',
  'ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].sort());
const sourceFiles=['infra/lib/scientific-active-campaign-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/scientific-upstream-release-review.ts',
  'infra/lib/scientific-upstream-registry-v2.ts',
  'infra/scripts/run-research-fast-path-registered-hosts-stage.ts',
  'infra/scripts/prepare-research-fast-path-registered-hosts-recovery.ts',
  'infra/test/scientific-active-rebind-review-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(p=>[p,sha(readFileSync(join(root,p)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={...historical,
  schemaVersion:'research-fast-path.active-registered-hosts-review-only-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-REGISTERED-HOSTS-REVIEW-ONLY-20261010',
  sourceInventorySha256:sha(inventoryBytes),historicalPacketSha256:sha(historicalBytes),
  completedNoWriteAdoptions:{templateReadbackSha256:readbackSha,templateS3VersionId:pub.versionId,
    createAckSha256:createSha},diagnosticEvidenceSha256:diagnosticSha,
  maxAdditionalWrites:{conditionalTemplatePutObject:0,CreateChangeSet:0,ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only two-stack/workload/budget and immutable-receipt preflight',
    'both-view strict review of the same existing change set with exact passive dependency set',
    'only one ExecuteChangeSet after separate exact approval and reviewed-effects recheck',
    'stable UPDATE_COMPLETE and exact three qualified Lambda readbacks'],
  prohibited:[...historical.prohibited,'template republication','CreateChangeSet replay'],
  executionAuthorized:false};
const packetBytes=JSON.stringify(packet,null,2)+'\n';
const manifest={schemaVersion:'research-fast-path.active-registered-hosts-review-only-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),sourceInventorySha256:sha(inventoryBytes),
  historicalPacketSha256:sha(historicalBytes),diagnosticEvidenceSha256:diagnosticSha,
  remainingAwsWrites:1,executed:false};
const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
mkdirSync(out);
for(const [name,bytes] of [['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes]] as const)writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,sourceInventorySha256:sha(inventoryBytes),
  manifestSha256:sha(manifestBytes),packetSha256:sha(packetBytes),awsCalls:0,awsWrites:0}));
