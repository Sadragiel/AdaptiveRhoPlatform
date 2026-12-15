/** Local-only proposal after the first registered-hosts change set rolled back. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const oldProposal=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const oldStage=join(source,'step4-six-stage-execution-20261010/active-registered-hosts');
const out=join(source,'step4-active-registered-hosts-rollback-recovery-20261010');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const exact=(path:string,expected:string)=>{
  const bytes=readFileSync(path);assert.equal(sha(bytes),expected,`changed: ${path}`);
  return JSON.parse(bytes.toString('utf8'));
};
const historicalPacketSha256='sha256:12321fc79c24b47f6d88d0f2829e78432d33bade6aabcafea84ebd111c52e5ec';
const rollbackDiagnosticSha256='sha256:935d675edb535919ec87d14ee8b5e0bd6b4de3c1a01f491efb93b4c44de75a54';
const historicalExecuteIntentSha256='sha256:172bdf9004c098ae552a96a242d594bdf212b56850ef5b1670f8c16120f9fdf2';
const historicalExecuteAckSha256='sha256:e70516f12b90ea97202cc21fa2ac934fa979cb3484ed4d4554a08774bd565875';
const publishedTemplateReceiptSha256='sha256:db5585cff5a7b13274f75898f6a714179fe39677aaa96d9d7a9884f5b12c4668';
const iamReadbackSha256='sha256:484b964500dc4dddc874838d3bb9f6cd2b791cf031cbfc5905dd9f196960c948';
const historical=exact(join(oldProposal,'packet.json'),historicalPacketSha256);
const diagnosis=exact(join(oldStage,'rollback-diagnostic',
  '935d675edb535919ec87d14ee8b5e0bd6b4de3c1a01f491efb93b4c44de75a54.json'),
  rollbackDiagnosticSha256);
exact(join(oldStage,'execute-intent.json'),historicalExecuteIntentSha256);
exact(join(oldStage,'execute-ack.json'),historicalExecuteAckSha256);
const published=exact(join(oldStage,'publish-readback.json'),publishedTemplateReceiptSha256);
const iam=exact(join(source,'step4-cfn-controller-zip-iam-readback-20261010.json'),iamReadbackSha256);
const preflightPath=join(source,'step4-registered-hosts-rollback-recovery-preflight-20261010.json');
const preflightBytes=readFileSync(preflightPath);
const preflight=JSON.parse(preflightBytes.toString('utf8'));
assert.equal(preflight.executionPlane.status,'UPDATE_ROLLBACK_COMPLETE');
assert.equal(preflight.executionPlane.templateHash,historical.beforeTemplateSha256);
assert.equal(preflight.controlPlane.status,'UPDATE_COMPLETE');
assert.equal(preflight.controlPlane.templateHash,historical.otherStackTemplateSha256);
assert.equal(preflight.ecsRunningTasks,0);assert.equal(preflight.ecsPendingTasks,0);
assert(Object.values(preflight.runningExecutionsByWorkflow).every(v=>v===0));
assert.equal(preflight.iamReadbackSha256,iamReadbackSha256);
assert.equal(iam.defaultVersion,'v18');
assert.equal(iam.addedStatement.Action,'s3:GetObjectVersion');
assert.equal(iam.addedStatement.Condition.StringEquals['s3:VersionId'],
  historical.controllerZipVersionId);
assert.equal(diagnosis.stackStatus,'UPDATE_ROLLBACK_COMPLETE');
assert.equal(diagnosis.liveTemplateMatchesBaseline,true);
assert.equal(diagnosis.liveTemplateSha256,historical.beforeTemplateSha256);
assert.equal(diagnosis.changeSetName,historical.changeSetName);
assert.equal(published.hash,historical.afterTemplateSha256);
assert(published.versionId&&published.versionId!=='null');
assert(!existsSync(join(oldStage,'completion.json')));
const sourceFiles=[
  'infra/lib/scientific-active-campaign-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/scientific-upstream-release-review.ts',
  'infra/lib/scientific-upstream-registry-v2.ts',
  'infra/scripts/run-research-fast-path-registered-hosts-stage.ts',
  'infra/scripts/prepare-research-fast-path-registered-hosts-rollback-recovery.ts',
  'infra/test/scientific-active-rebind-review-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(path=>[path,sha(readFileSync(join(root,path)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={...historical,
  schemaVersion:'research-fast-path.active-registered-hosts-rollback-recovery-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-REGISTERED-HOSTS-ROLLBACK-RECOVERY-20261010',
  sourceInventorySha256:sha(inventoryBytes),historicalPacketSha256,
  rollbackDiagnosticSha256,historicalExecuteIntentSha256,historicalExecuteAckSha256,
  publishedTemplateReceiptSha256,templateS3VersionId:published.versionId,
  iamReadbackSha256,preflightSha256:sha(preflightBytes),
  failedChangeSetName:historical.changeSetName,
  changeSetName:`research-fast-path-registered-hosts-recovery-${historical.afterTemplateSha256.slice(7,23)}`,
  maxAdditionalWrites:{conditionalTemplatePutObject:0,CreateChangeSet:1,
    ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only two-stack/workload/budget, IAM v18 and immutable-asset preflight',
    'new change set only; exact versioned template no-write adoption',
    'strict both-view review and separate exact approval before one ExecuteChangeSet',
    'stable UPDATE_COMPLETE and exact three qualified Lambda readbacks'],
  prohibited:[...historical.prohibited,'old failed change-set replay/deletion',
    'template republication','reusing old CreateChangeSet receipt'],
  executionAuthorized:false};
assert.notEqual(packet.changeSetName,packet.failedChangeSetName);
const packetBytes=JSON.stringify(packet,null,2)+'\n';
const manifest={schemaVersion:'research-fast-path.active-registered-hosts-rollback-recovery-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),
  sourceInventorySha256:sha(inventoryBytes),historicalPacketSha256,
  rollbackDiagnosticSha256,iamReadbackSha256,preflightSha256:sha(preflightBytes),
  remainingAwsWrites:2,executed:false};
const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
mkdirSync(out);
for(const [name,bytes] of [['source-inventory.json',inventoryBytes],
  ['packet.json',packetBytes],['manifest.json',manifestBytes]] as const)
  writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,approvalId:packet.approvalId,
  sourceInventorySha256:sha(inventoryBytes),packetSha256:sha(packetBytes),
  manifestSha256:sha(manifestBytes),awsCalls:0,awsWrites:0}));
