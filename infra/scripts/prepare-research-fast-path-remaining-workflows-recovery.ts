/** Local-only review-only continuation of the existing remaining-workflows change set. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const oldDir=join(source,'step4-active-remaining-workflows-proposal-v3-20261010');
const stage=join(source,'step4-six-stage-execution-20261010/active-remaining-workflows');
const out=join(source,'step4-active-remaining-workflows-review-only-recovery-20261011');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const historicalBytes=readFileSync(join(oldDir,'packet.json'));
assert.equal(sha(historicalBytes),'sha256:34bc786798991f87ba994f418c125f6bc0ad938c33c1b4cfa8f986a6ba9bac48');
const historical=JSON.parse(historicalBytes.toString('utf8'));
const exact=(name:string,digest:string)=>assert.equal(sha(readFileSync(join(stage,name))),digest,`${name} changed`);
const readbackSha='sha256:783666992b5845a31e24930495a2e3b1c6f277a6dd201493685d05e29234466a';
const createSha='sha256:87de16ed5f0dfbef05ca09fc9fcc24f58ea01f3d0c834d0096d346c80d5cdfba';
const diagnosticSha='sha256:955fb969e1745f92bc31cd4d9e130d1f6a5d5257fc3ad0f84bf42d49b790a7fb';
exact('publish-readback.json',readbackSha);exact('create-ack.json',createSha);
const diagnosticPath=join(stage,'diagnostic',diagnosticSha.slice(7)+'.json');
assert.equal(sha(readFileSync(diagnosticPath)),diagnosticSha);
for(const name of ['review.json','recovery-review.json','execute-intent.json','execute-ack.json','completion.json'])
  assert(!existsSync(join(stage,name)),`historical ${name} exists`);
const pub=JSON.parse(readFileSync(join(stage,'publish-readback.json'),'utf8'));
const created=JSON.parse(readFileSync(join(stage,'create-ack.json'),'utf8'));
const diagnostic=JSON.parse(readFileSync(diagnosticPath,'utf8'));
assert.equal(pub.hash,historical.afterTemplateSha256);
assert.equal(pub.versionId,'Mp9wA0t2Xd2fG_FGJttXCI6uFpMFqM9n');
assert.equal(created.name,historical.changeSetName);
assert.equal(created.templateHash,historical.afterTemplateSha256);
assert.equal(diagnostic.changeSetName,historical.changeSetName);
assert.equal(diagnostic.changeSetId,created.changeSetId);
assert.equal(diagnostic.packetSha256,sha(historicalBytes));
assert.equal(diagnostic.beforeTemplateHash,historical.beforeTemplateSha256);
assert.equal(diagnostic.proposedTemplateHash,historical.afterTemplateSha256);
assert.deepEqual(diagnostic.passiveDependencies.map((x:any)=>[x.logicalId,x.semanticEquality,
  x.contextEqualityOutsideDefinition,x.definitionHasIntrinsic]),[
  ['AdaptiveControllerWorkflow',true,true,false],
  ['ScientificV2FinalizerCompanion',true,true,false]]);
const core=[...historical.modifiedWorkflowLogicalIds,...historical.retainedVersionReplacementLogicalIds].sort();
assert.deepEqual(diagnostic.standard.map((x:any)=>x.logicalId).sort(),core);
assert.deepEqual(diagnostic.detailed.map((x:any)=>x.logicalId).sort(),
  [...core,'AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion'].sort());
for(const id of ['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion']){
  const x=diagnostic.detailed.find((v:any)=>v.logicalId===id);
  assert.equal(x.type,'AWS::StepFunctions::StateMachine');assert.equal(x.action,'Modify');
  assert.equal(x.replacement,'False');assert.deepEqual(x.scope,['Properties']);
  assert.equal(x.details.length,1);assert.equal(x.details[0].target.Attribute,'Properties');
  assert.equal(x.details[0].target.Name,'Definition');
  assert.equal(x.details[0].target.RequiresRecreation,'Never');
  assert.equal(x.details[0].evaluation,'Static');
  assert.equal(x.details[0].changeSource,'DirectModification');
  assert.equal(x.details[0].causingEntity,undefined);
}
const sourceFiles=['infra/lib/scientific-active-campaign-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/scientific-upstream-release-review.ts',
  'infra/lib/scientific-upstream-registry-v2.ts',
  'infra/scripts/run-research-fast-path-remaining-workflows-stage.ts',
  'infra/scripts/prepare-research-fast-path-remaining-workflows-recovery.ts',
  'infra/test/scientific-active-rebind-review-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(p=>[p,sha(readFileSync(join(root,p)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={...historical,
  schemaVersion:'research-fast-path.active-remaining-workflows-review-only-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-REMAINING-WORKFLOWS-REVIEW-ONLY-20261011',
  sourceInventorySha256:sha(inventoryBytes),historicalPacketSha256:sha(historicalBytes),
  completedNoWriteAdoptions:{templateReadbackSha256:readbackSha,templateS3VersionId:pub.versionId,
    createAckSha256:createSha},diagnosticEvidenceSha256:diagnosticSha,
  maxAdditionalWrites:{conditionalTemplatePutObject:0,CreateChangeSet:0,ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only two-stack/workload/budget and immutable-receipt preflight',
    'strict both-view review of the same existing change set with exact two passive dependencies',
    'only one ExecuteChangeSet after separate exact approval and reviewed-effects recheck',
    'stable UPDATE_COMPLETE and exact observer/launch qualified workflow readback'],
  prohibited:[...historical.prohibited,'template republication','CreateChangeSet replay'],
  executionAuthorized:false};
const packetBytes=JSON.stringify(packet,null,2)+'\n';
const manifest={schemaVersion:'research-fast-path.active-remaining-workflows-review-only-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),sourceInventorySha256:sha(inventoryBytes),
  historicalPacketSha256:sha(historicalBytes),diagnosticEvidenceSha256:diagnosticSha,
  remainingAwsWrites:1,executed:false};
const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
mkdirSync(out);
for(const [name,bytes] of [['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes]] as const)writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,sourceInventorySha256:sha(inventoryBytes),
  manifestSha256:sha(manifestBytes),packetSha256:sha(packetBytes),awsCalls:0,awsWrites:0}));
