import assert from 'node:assert/strict';
import test from 'node:test';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planScientificPilotRetainV2,reviewScientificPilotRetainViewsV2,verifyScientificPilotRetainedCodeV2}
 from '../lib/scientific-pilot-retain-compaction-v2.js';

const account='000000000000', code='a'.repeat(64);
const hash=(input:unknown)=>contentHash(Buffer.from(JSON.stringify(input)));
const name=(n:number)=>'ScientificV2CampaignObserverVersion'+n.toString(16);
const arn=(n:number)=>'arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-observer:'+n;
function fixture(){
 const versions=Array.from({length:25},(_,i)=>({logicalId:name(i+1),arn:arn(i+1),status:'CREATE_COMPLETE'}));
 const execution: Parameters<typeof planScientificPilotRetainV2>[0]['execution']={Resources:{
  ...Object.fromEntries(versions.map(v=>[v.logicalId,{Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{CodeSha256:code}}])),
  ...Object.fromEntries(Array.from({length:475},(_,i)=>['Function'+i,{Type:'AWS::Lambda::Function'}])),
 }};
 const control={Resources:{Pin:{Properties:{FunctionName:{Ref:name(2)}}}}};
 const references=[{States:{Invoke:{FunctionName:arn(1)}}}];
 const plan=()=>planScientificPilotRetainV2({account,expectedTemplateHash:hash(execution),execution,control,
  liveRuntimeReferences:references,stackVersions:versions});
 return {execution,control,versions,references,plan};
}

test('Retain projection frees exactly nine slots and protects active ARN and cross-stack references',()=>{
 const {plan,execution}=fixture(),result=plan();
 assert.equal(result.before,500);
 assert.equal(result.after,491);
 assert.equal(result.after+result.plannedVersionAdditions.length,500);
 assert.equal(Object.keys(execution.Resources).length,500);
 assert(!result.removals.some(r=>[name(1),name(2),name(25)].includes(r.logicalId)));
 const physical=result.removals.map(r=>({arn:r.arn,version:r.arn.split(':').at(-1)!,codeSha256:code}));
 assert.equal(verifyScientificPilotRetainedCodeV2(result,physical).length,9);
 assert.throws(()=>verifyScientificPilotRetainedCodeV2(result,physical.slice(1)),/length|Expected/);
 const changed=physical.map((row,i)=>i===0?{...row,codeSha256:'b'.repeat(64)}:row);
 assert.throws(()=>verifyScientificPilotRetainedCodeV2(result,changed),/code drift/);
});

test('projection cannot fall back to Delete, a foreign family or changing the baseline',()=>{
 const f=fixture();
 f.execution.Resources[name(3)].DeletionPolicy='Delete';
 assert(!f.plan().removals.some(r=>r.logicalId===name(3)));
 f.versions[1].arn=f.versions[1].arn.replace('observer','controller');
 assert.throws(f.plan,/logical family/);
 const v=fixture();
 assert.throws(()=>planScientificPilotRetainV2({account,expectedTemplateHash:code,execution:v.execution,control:v.control,
  liveRuntimeReferences:v.references,stackVersions:v.versions}),/baseline drift/);
});

test('both change-set views must remove the exact physical version with Retain and no additional change',()=>{
 const p=fixture().plan(),changeSetId='local-change-set';
 const view={ChangeSetId:changeSetId,Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
  Changes:p.removals.map(r=>({Type:'Resource',ResourceChange:{Action:'Remove',ResourceType:'AWS::Lambda::Version',
   LogicalResourceId:r.logicalId,PhysicalResourceId:r.arn,PolicyAction:'Retain'}}))};
 assert.equal(reviewScientificPilotRetainViewsV2(p,changeSetId,p.target,view,view).removedLogicalIds.length,9);
 for (const change of [
  (d:typeof view)=>{d.Changes[0].ResourceChange.PolicyAction='Delete';},
  (d:typeof view)=>{d.Changes[0].ResourceChange.PhysicalResourceId=arn(23);},
  (d:typeof view)=>{d.Changes.push(d.Changes[0]);},
  (d:typeof view)=>{d.Status='CREATE_PENDING';},
 ]){
  const d=structuredClone(view);change(d);
  assert.throws(()=>reviewScientificPilotRetainViewsV2(p,changeSetId,p.target,view,d));
 }
 const changed=structuredClone(p.target);changed.Resources.Function3.Type='AWS::S3::Bucket';
 assert.throws(()=>reviewScientificPilotRetainViewsV2(p,changeSetId,changed,view,view),/projected template/);
});

test('exact staged quota counts added IDs once and excludes versions bound by staged targets',()=>{
 const f=fixture(), first=structuredClone(f.execution), second=structuredClone(f.execution);
 first.Resources.PilotValidator={Type:'AWS::Lambda::Version'};
 second.Resources.PilotValidator=first.Resources.PilotValidator;
 second.Resources.PilotObserver={Type:'AWS::Lambda::Version'};
 second.Resources.Function7.Properties={FunctionName:{Ref:name(3)}};
 const input={account,expectedTemplateHash:hash(f.execution),execution:f.execution,control:f.control,
  liveRuntimeReferences:f.references,stackVersions:f.versions,stagedExecutionTemplates:[first,second]};
 const plan=planScientificPilotRetainV2(input);
 assert.equal(plan.removals.length,2);
 assert.equal(plan.after,498);
 assert.deepEqual(plan.plannedVersionAdditions,['PilotObserver','PilotValidator']);
 assert.deepEqual(plan.stagedTargets?.map(stage=>stage.resourceCount),[499,500]);
 assert.equal(plan.highestProjectedCount,500);
 assert(!plan.removals.some(row=>[name(1),name(2),name(3)].includes(row.logicalId)));
 assert.equal(Object.keys(second.Resources).length,502);
 const alreadyRemoved=structuredClone(second);
 delete alreadyRemoved.Resources[name(4)];
 assert.throws(()=>planScientificPilotRetainV2({...input,stagedExecutionTemplates:[alreadyRemoved]}),/already removes/);
});
