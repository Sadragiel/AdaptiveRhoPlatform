import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createAdaptiveReleaseGroupMaterializer} from '../scripts/support/adaptive-release-group-materializer.js';
import {AdaptiveReleaseEvidenceJournal,redactAdaptiveReleaseEvidence,restoreAdaptiveReleaseEvidence} from '../scripts/support/adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from '../scripts/support/adaptive-release-input-store.js';
import {bindingFixture} from './fixtures/adaptive-binding-release.js';
import {releaseHash,type ReleaseCompletion} from '../lib/adaptive-release-transaction.js';
import type {ReleaseGroupContext,AdaptiveReleaseGroupPlan} from '../lib/adaptive-release-group.js';

function setup(){
  const f=bindingFixture(false),root=mkdtempSync(join(tmpdir(),'adaptive-group-materializer-')),calls:string[]=[],beforeTask={taskDefinition:{
    taskDefinitionArn:f.beforeInventory.AdaptiveWorkerTask.physicalId,status:'ACTIVE',containerDefinitions:[{image:f.before.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image}]}};
  const call=async(op:string,input:Record<string,unknown>)=>{calls.push(op);const name=String(input.StackName),execution=name.endsWith('ExecutionPlane'),template=execution?f.before:f.other,
      inventory=execution?f.beforeInventory:f.otherInventory;
    if(op==='cloudformation:describe-stacks')return {Stacks:[{StackName:name,StackId:`arn:aws:cloudformation:us-east-1:${f.account}:stack/${name}/id`,StackStatus:'UPDATE_COMPLETE',RoleARN:`arn:aws:iam::${f.account}:role/cdk-hnb659fds-cfn-exec-role-${f.account}-us-east-1`}]};
    if(op==='cloudformation:get-template')return {TemplateBody:template};
    if(op==='cloudformation:list-stack-resources')return {StackResourceSummaries:Object.entries<any>(inventory).map(([id,v])=>({LogicalResourceId:id,ResourceType:v.type,PhysicalResourceId:v.physicalId,ResourceStatus:'UPDATE_COMPLETE'}))};
    throw Error('unexpected '+op);
  };
  const group:AdaptiveReleaseGroupPlan={schemaVersion:'14B.adaptive-release-group.1',approvalId:'LOCAL-MATERIALIZER-NOT-AUTHORITY',issuedAt:900,expiresAt:1900,
    approvedInventoryHash:releaseHash('inventory'),initialStackHashes:{'AdaptiveRhoPlatform-dev-ExecutionPlane':releaseHash(f.before),'AdaptiveRhoPlatform-dev-ControlPlane':releaseHash(f.other)}};
  const context:ReleaseGroupContext={group,phase:'worker-image',stackHashes:structuredClone(group.initialStackHashes),completed:{},completedPlans:{},historicalCompleted:{},historicalPlans:{},dependencyReceipts:{},auxiliaryReceipts:{}};
  let observations=0;const dependencies={call,now:()=>1000,permissions:async()=>({at:1000,inputHash:releaseHash('x'),policyReadbackHash:releaseHash('p')}),save:()=>{}};
  const materialize=createAdaptiveReleaseGroupMaterializer({account:f.account,inputDirectory:join(root,'inputs'),evidenceDirectory:join(root,'evidence')},dependencies,async view=>{
    observations++;assert.equal(view.baseline.stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'].templateHash,releaseHash(f.before));
    return {account:f.account,before:f.before,other:f.other,beforeInventory:f.beforeInventory,otherInventory:f.otherInventory,beforeTask,
      oldWorkerImage:beforeTask.taskDefinition.containerDefinitions[0].image.split('@')[1],newWorkerImage:'sha256:'+'a'.repeat(64)};
  });
  return {f,root,calls,context,materialize,dependencies,beforeTask,get observations(){return observations;}};
}
test('group materializer freezes an actual two-stack observation and reproduces the exact plan on resume',async()=>{
  const x=setup(),first=await x.materialize(x.context);assert.equal(x.observations,1);assert.equal(first.plan.phase,'worker-image');
  assert.equal(readdirSync(join(x.root,'inputs')).length,1);const calls=x.calls.length;
  const resumed=await x.materialize({...x.context,recordedPlan:first.plan});assert.deepEqual(resumed.plan,first.plan);
  assert.equal(x.observations,1);assert.equal(x.calls.length,calls,'resume must not reconstruct input from AWS');
});
test('materializer advances with the exact composer-canonical input it persisted',async()=>{
  const x=setup(),first=await x.materialize(x.context),store=new AdaptiveReleaseInputStore(join(x.root,'inputs')),
    frozen=store.load('worker-image',first.plan.inputHash,x.f.account);
  assert.equal(releaseHash(frozen),first.plan.inputHash);
  assert.deepEqual((await x.materialize({...x.context,recordedPlan:first.plan})).plan,first.plan);
});
test('evidence lookup returns only the readback pinned by a completion receipt',()=>{
  const x=setup(),journal=new AdaptiveReleaseEvidenceJournal(join(x.root,'evidence')),qualified={version:`arn:aws:lambda:us-east-1:${x.f.account}:function:test:7`},retained={old:'ok'},
    completion:ReleaseCompletion={at:1000,templateHash:releaseHash('next'),otherStackHash:releaseHash('other'),planHash:releaseHash('plan'),
      qualifiedReadbackHash:releaseHash(qualified),retainedResourceReadbackHash:releaseHash(retained),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
  journal.save('worker-image-readback',JSON.parse(JSON.stringify({readback:{qualified,retained},ri:{},oi:{}}).replaceAll(x.f.account,'<ACCOUNT_ID>')));
  assert.deepEqual(journal.loadPhaseReadback('worker-image',completion,x.f.account),{qualified,retained});
  assert.throws(()=>journal.loadPhaseReadback('disabled-hosts',completion,x.f.account),/not found/);
});
test('evidence codec distinguishes the account from a twelve-digit Lambda revision UUID suffix',()=>{
  const x=setup(),journal=new AdaptiveReleaseEvidenceJournal(join(x.root,'evidence')),
    readback={qualified:{arn:`arn:aws:lambda:us-east-1:${x.f.account}:function:test:7`,revisionId:`f70c3215-5f53-4757-8958-${x.f.account}`},retained:{old:'ok'}},
    completion:ReleaseCompletion={at:1000,templateHash:releaseHash('next'),otherStackHash:releaseHash('other'),planHash:releaseHash('plan'),
      qualifiedReadbackHash:releaseHash(readback.qualified),retainedResourceReadbackHash:releaseHash(readback.retained),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
  const redacted:any=redactAdaptiveReleaseEvidence({readback},x.f.account),raw=JSON.stringify(redacted);
  assert(raw.includes('<ACCOUNT_ID>'));assert(raw.includes('<TWELVE_DIGITS:AAAAAAAAAAAA>'));assert(!raw.includes(x.f.account));
  assert.deepEqual(restoreAdaptiveReleaseEvidence(redacted,x.f.account),{readback});
  journal.save('worker-image-readback',redacted);
  assert.deepEqual(journal.loadPhaseReadback('worker-image',completion,x.f.account),readback);
});
test('recovery evidence is append-only and cannot normalize a mismatched completion',()=>{
  const x=setup(),journal=new AdaptiveReleaseEvidenceJournal(join(x.root,'evidence')),
    readback={qualified:{revisionId:'f70c3215-5f53-4757-8958-123456789012'},retained:{old:'ok'}},
    completion:ReleaseCompletion={at:1000,templateHash:releaseHash('next'),otherStackHash:releaseHash('other'),planHash:releaseHash('plan'),
      qualifiedReadbackHash:releaseHash(readback.qualified),retainedResourceReadbackHash:releaseHash(readback.retained),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
  const recovered=journal.appendRecoveredPhaseReadback('finalizer',completion,readback,x.f.account);
  assert.deepEqual(recovered.readback,readback);assert.match(recovered.digest,/^sha256:[a-f0-9]{64}$/);
  const wrong={qualified:{revisionId:'f70c3215-5f53-4757-8958-000000000000'},retained:{old:'ok'}};
  assert.throws(()=>journal.appendRecoveredPhaseReadback('finalizer',completion,wrong,x.f.account),/qualified readback hash mismatch/);
  assert.throws(()=>redactAdaptiveReleaseEvidence({value:'<ACCOUNT_ID>'},x.f.account),/reserved evidence marker/);
  assert.throws(()=>redactAdaptiveReleaseEvidence({value:123456789012},x.f.account),/typed codec/);
});
test('materializer reads omitted predecessor input and readback only from exact local historical evidence',async()=>{
  const x=setup(),input:any={account:x.f.account,before:x.f.before,other:x.f.other,beforeInventory:x.f.beforeInventory,otherInventory:x.f.otherInventory,beforeTask:x.beforeTask,
      oldWorkerImage:x.beforeTask.taskDefinition.containerDefinitions[0].image.split('@')[1],newWorkerImage:'sha256:'+'a'.repeat(64)},
    store=new AdaptiveReleaseInputStore(join(x.root,'inputs')),inputHash=store.capture('worker-image',input),
    plan:any={schemaVersion:'14B.adaptive-release-transaction.1',phase:'worker-image',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',approvalId:'OLDER',issuedAt:1,expiresAt:2,
      inputHash,templateHash:releaseHash('historical-template'),baselineHash:releaseHash('historical-before'),otherStackHash:releaseHash(x.f.other),reviewedEffectsHash:releaseHash('effects'),dependencyReceipts:{}},
    readback={qualified:{version:'exact'},retained:{version:'retained'}},completion:ReleaseCompletion={at:2,templateHash:plan.templateHash,otherStackHash:plan.otherStackHash,
      planHash:releaseHash(plan),qualifiedReadbackHash:releaseHash(readback.qualified),retainedResourceReadbackHash:releaseHash(readback.retained),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
  new AdaptiveReleaseEvidenceJournal(join(x.root,'evidence')).save('worker-image-readback',redactAdaptiveReleaseEvidence({readback},x.f.account));
  let observed=false;const materialize=createAdaptiveReleaseGroupMaterializer({account:x.f.account,inputDirectory:join(x.root,'inputs'),evidenceDirectory:join(x.root,'evidence')},x.dependencies,async view=>{
    observed=true;assert.deepEqual(view.predecessor('worker-image'),readback);assert.deepEqual(view.predecessorInput('worker-image'),input);return input;});
  await materialize({...x.context,historicalCompleted:{'worker-image':completion},historicalPlans:{'worker-image':plan}});assert.equal(observed,true);
});
