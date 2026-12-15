/** Pure, reviewed pilot runtime migration: six task definitions only. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import {assertResearchFastPathTemplateQuota} from './research-fast-path-template-quota.js';
import type {LaunchPlanV2} from './scientific-launch-plan-v2.js';

export interface PilotRuntimeImages {python:string;execution:string}
const digest=(v:string)=>assert.match(v,/^sha256:[a-f0-9]{64}$/);
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));

export function pilotRuntimeUpdate(template:any,templateHash:string,account:string,oldPlan:LaunchPlanV2,images:PilotRuntimeImages){
 assert.equal(hash(template),templateHash);assert.match(account,/^[0-9]{12}$/);digest(images.python);digest(images.execution);assert.notEqual(images.python,images.execution);
 const out=structuredClone(template),before=template.Resources,after=out.Resources,modified:string[]=[];
 for(const stage of scientificStagesV2){const id='ScientificV2'+stage[0].toUpperCase()+stage.slice(1)+'Task',resource=after[id],original=before[id];
  assert(resource?.Type==='AWS::ECS::TaskDefinition'&&original?.Type==='AWS::ECS::TaskDefinition');const containers=resource.Properties.ContainerDefinitions;
  assert(Array.isArray(containers)&&containers.length===1&&containers[0].Name==='worker');assert.equal(resource.Properties.Family,`adaptive-rho-dev-scientific-${stage}`);
  const expected=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${oldPlan.stages[stage].imageDigest}`;assert.equal(containers[0].Image,expected);
  const legacyCommand=stage==='execution'?'--scientific-execution-v2':'--scientific-v2';
  const pilotCommand=stage==='execution'?'--pilot-execution-v1':'--pilot-python-v1';
  assert(Array.isArray(containers[0].Command)&&containers[0].Command.length===1&&
   [legacyCommand,pilotCommand].includes(containers[0].Command[0]),'baseline task entrypoint differs from reviewed '+stage);
  containers[0].Image=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${stage==='execution'?images.execution:images.python}`;
  containers[0].Command=[pilotCommand];resource.DeletionPolicy='Retain';resource.UpdateReplacePolicy='Retain';modified.push(id);
 }
 const actual=Object.keys(before).filter(id=>hash(before[id])!==hash(after[id]));assert.deepEqual(actual.sort(),modified.sort());
 return {template:out,modified:Object.freeze(modified),images:Object.freeze({...images}),requiresObservedTaskDefinitionArns:true,deployAuthorized:false};
}

/** Verify the task-only stage's two AWS views and exact template before execution.
 * CloudFormation can report unchanged Step Functions definitions in its detailed
 * view. Such rows are allowed solely as literal, in-place, unchanged effects. */
export function reviewPilotRuntimeChangeViewsV2(before:any,projection:ReturnType<typeof pilotRuntimeUpdate>,
 standard:any,detailed:any,proposed:any){
 assert.deepEqual(proposed,projection.template,'pilot runtime template differs from exact projection');
 const count=assertResearchFastPathTemplateQuota(proposed), ids=[...projection.modified].sort();
 const baselineIds=Object.keys(before.Resources).sort();
 assert.deepEqual(Object.keys(proposed.Resources).sort(),baselineIds);
 assert.deepEqual(baselineIds.filter(id=>hash(before.Resources[id])!==hash(proposed.Resources[id])),ids);
 for(const id of ids){
  assert.equal(proposed.Resources[id].DeletionPolicy,'Retain');
  assert.equal(proposed.Resources[id].UpdateReplacePolicy,'Retain');
 }
 const passive=new Set(['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow']);
 assert(standard.ChangeSetId&&standard.StackId);
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);
 assert.equal(standard.StackId,detailed.StackId);
 for(const [isDetailed,view] of [[false,standard],[true,detailed]] as const){
  assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');
  assert.equal(view.Status,'CREATE_COMPLETE');
  assert.equal(view.ExecutionStatus,'AVAILABLE');
  assert(!view.NextToken&&!view.IncludeNestedStacks);
  assert(Array.isArray(view.Changes));
  const seen=new Set<string>(),reviewed:string[]=[];
  for(const change of view.Changes){
   const r=change.ResourceChange,id=r?.LogicalResourceId;
   assert.equal(change.Type,'Resource');
   assert(typeof id==='string'&&!seen.has(id),'duplicate change-set effect');
   seen.add(id);
   assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);
   assert.equal(r.Action,'Modify');
   assert.deepEqual(r.Scope,['Properties']);
   if(ids.includes(id)){
    assert.equal(r.ResourceType,'AWS::ECS::TaskDefinition');
    assert.equal(r.Replacement,'True');
    assert.equal(r.PolicyAction,'ReplaceAndRetain');
    assert(Array.isArray(r.Details)&&r.Details.length>0,'task replacement details missing');
    for(const entry of r.Details){
     assert.equal(entry.Target?.Attribute,'Properties');
     assert.equal(entry.Target?.Name,'ContainerDefinitions');
     const path=entry.Target?.Path;
     if(path!==undefined)assert.match(path,/^\/Properties\/ContainerDefinitions(?:\/0(?:\/(?:Image|Command)(?:\/0)?)?)?$/);
     assert.equal(entry.Evaluation,'Static');
     assert.equal(entry.ChangeSource,'DirectModification');
     assert.equal(entry.CausingEntity,undefined);
     assert.equal(entry.Target?.RequiresRecreation,'Always');
    }
    reviewed.push(id);
   }else{
    assert(isDetailed&&passive.has(id),'unexpected workflow effect in pilot runtime change set');
    assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');
    assert.equal(r.Replacement,'False');
    assert(!r.PolicyAction||r.PolicyAction==='Retain');
    const old=before.Resources[id],target=proposed.Resources[id];
    assert(old&&target);
    assert.deepEqual(old,target);
    const definition=target.Properties.Definition;
    assert(definition&&typeof definition==='object');
    const hasIntrinsic=(value:unknown):boolean=>Boolean(value&&typeof value==='object'&&
     Object.entries(value).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child)));
    assert(!hasIntrinsic(definition),'passive workflow definition has unresolved substitutions');
    assert.equal(r.Details?.length,1);
    const d=r.Details[0],t=d.Target;
    assert.equal(t?.Attribute,'Properties');
    assert.equal(t.Name,'Definition');
    if(t.Path!==undefined)assert.equal(t.Path,'/Properties/Definition');
    assert.equal(t.RequiresRecreation,'Never');
    assert.equal(d.Evaluation,'Static');
    assert.equal(d.ChangeSource,'DirectModification');
    assert.equal(d.CausingEntity,undefined);
    assert.equal(typeof r.BeforeContext,'string');
    assert.equal(typeof r.AfterContext,'string');
    const oldContext=JSON.parse(r.BeforeContext),newContext=JSON.parse(r.AfterContext);
    assert.equal(oldContext.Properties?.StateMachineName,target.Properties.StateMachineName);
    assert.equal(newContext.Properties?.StateMachineName,target.Properties.StateMachineName);
    delete oldContext.Properties.Definition;
    delete newContext.Properties.Definition;
    assert.deepEqual(oldContext,newContext,'non-definition workflow context changed');
   }
  }
  assert.deepEqual(reviewed.sort(),ids,'task changes missing in change-set view');
 }
 return {resourceCount:count,templateHash:hash(proposed),standardHash:hash(standard),detailedHash:hash(detailed),
  reviewedTaskReplacements:ids,executeAuthorized:false as const};
}
