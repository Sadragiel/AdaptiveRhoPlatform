import test from 'node:test';import assert from 'node:assert/strict';
import {pilotRuntimeUpdate,reviewPilotRuntimeChangeViewsV2} from '../lib/pilot-runtime-update.js';import {scientificRuntimeResourcesV2,scientificRuntimeImagesV2} from '../lib/scientific-runtime-resources-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const h='sha256:'+'a'.repeat(64),account='000000000000',resources=scientificRuntimeResourcesV2(account,{campaign:'v2-'+ 'a'.repeat(32),configurationHash:h,codeRevision:'6d7b466af25e52d419254740b9fa75e9983b02d9',assemblyHash:'1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a'});
const template={Resources:resources},plan:any={stages:Object.fromEntries(['generation','evaluation','training','selection','execution','reduction'].map(s=>[s,{imageDigest:s==='execution'?scientificRuntimeImagesV2.execution:scientificRuntimeImagesV2.python}]))};
test('pilot runtime migration changes only six retained task definitions',()=>{const images={python:'sha256:'+'b'.repeat(64),execution:'sha256:'+'c'.repeat(64)},r=pilotRuntimeUpdate(template,contentHash(Buffer.from(JSON.stringify(template))),account,plan,images);assert.equal(r.modified.length,6);for(const id of r.modified){assert.equal(r.template.Resources[id].DeletionPolicy,'Retain');assert.match(r.template.Resources[id].Properties.ContainerDefinitions[0].Command[0],/^--pilot-/);}assert.equal(r.deployAuthorized,false);});
test('pilot runtime migration refuses baseline image drift',()=>{const bad=structuredClone(template);bad.Resources.ScientificV2GenerationTask.Properties.ContainerDefinitions[0].Image='wrong';assert.throws(()=>pilotRuntimeUpdate(bad,contentHash(Buffer.from(JSON.stringify(bad))),account,plan,{python:'sha256:'+'b'.repeat(64),execution:'sha256:'+'c'.repeat(64)}));});


test('task-only pilot review requires both exact views and declines unsafe workflow or physical changes',()=>{
 const before={Resources:{...template.Resources,ScientificV2LaunchWorkflow:{Type:'AWS::StepFunctions::StateMachine',
  Properties:{StateMachineName:'fixture-launch',Definition:{StartAt:'Done',States:{Done:{Type:'Succeed'}}}}}}};
 const projection=pilotRuntimeUpdate(before,contentHash(Buffer.from(JSON.stringify(before))),account,plan,
  {python:'sha256:'+'b'.repeat(64),execution:'sha256:'+'c'.repeat(64)});
 const standard:{ChangeSetId:string;StackId:string;StackName:string;Status:string;ExecutionStatus:string;
  Changes:Array<{Type:string;ResourceChange:Record<string,any>}>}={ChangeSetId:'fixture-change-set',StackId:'fixture-stack',StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',
  Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:projection.modified.map(LogicalResourceId=>({
   Type:'Resource',ResourceChange:{LogicalResourceId,ResourceType:'AWS::ECS::TaskDefinition',Action:'Modify',
    Replacement:'True',PolicyAction:'ReplaceAndRetain',Scope:['Properties'],Details:[{Evaluation:'Static',
     ChangeSource:'DirectModification',Target:{Attribute:'Properties',Name:'ContainerDefinitions',RequiresRecreation:'Always',
      Path:'/Properties/ContainerDefinitions/0/Image'}}]}}))};
 const detailed=structuredClone(standard);
 const passive={Type:'Resource',ResourceChange:{LogicalResourceId:'ScientificV2LaunchWorkflow',
  ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',PolicyAction:'Retain',Scope:['Properties'],
  BeforeContext:JSON.stringify({Properties:{StateMachineName:'fixture-launch',Definition:'before-signature'}}),
  AfterContext:JSON.stringify({Properties:{StateMachineName:'fixture-launch',Definition:'after-signature'}}),
  Details:[{Evaluation:'Static',ChangeSource:'DirectModification',Target:{Attribute:'Properties',Name:'Definition',RequiresRecreation:'Never',Path:'/Properties/Definition'}}]}};
 detailed.Changes.push(passive);
 const review=reviewPilotRuntimeChangeViewsV2(before,projection,standard,detailed,projection.template);
 assert.equal(review.reviewedTaskReplacements.length,6);
 assert.equal(review.executeAuthorized,false);
 const wrong=structuredClone(detailed);
 wrong.Changes[0].ResourceChange.PolicyAction='ReplaceAndDelete';
 assert.throws(()=>reviewPilotRuntimeChangeViewsV2(before,projection,standard,wrong,projection.template));
 const role=structuredClone(detailed);
 role.Changes.at(-1)!.ResourceChange.AfterContext=JSON.stringify({Properties:{StateMachineName:'fixture-launch',
  Definition:'after-signature',RoleArn:'other-role'}});
 assert.throws(()=>reviewPilotRuntimeChangeViewsV2(before,projection,standard,role,projection.template),/non-definition/);
 const unexpected=structuredClone(detailed);
 unexpected.Changes[0].ResourceChange.Details[0].Target.Path='/Properties/ContainerDefinitions/0/User';
 assert.throws(()=>reviewPilotRuntimeChangeViewsV2(before,projection,standard,unexpected,projection.template));
 assert.throws(()=>reviewPilotRuntimeChangeViewsV2(before,projection,detailed,detailed,projection.template),/unexpected workflow/);
});


test('pilot runtime replacement accepts the already migrated entrypoints and rejects unrelated commands',()=>{
 const images={python:'sha256:'+'b'.repeat(64),execution:'sha256:'+'c'.repeat(64)};
 const migrated=structuredClone(template);
 for(const [id,task] of Object.entries(migrated.Resources)){
  if(task.Type!=='AWS::ECS::TaskDefinition')continue;
  task.Properties.ContainerDefinitions[0].Command=[id==='ScientificV2ExecutionTask'?'--pilot-execution-v1':'--pilot-python-v1'];
 }
 const digest=(input:unknown)=>contentHash(Buffer.from(JSON.stringify(input)));
 const next=pilotRuntimeUpdate(migrated,digest(migrated),account,plan,images);
 assert.equal(next.modified.length,6);
 for(const id of next.modified)
  assert.deepEqual(next.template.Resources[id].Properties.ContainerDefinitions[0].Command,
   migrated.Resources[id].Properties.ContainerDefinitions[0].Command);
 migrated.Resources.ScientificV2ExecutionTask.Properties.ContainerDefinitions[0].Command=['--pilot-python-v1'];
 assert.throws(()=>pilotRuntimeUpdate(migrated,digest(migrated),account,plan,images),/entrypoint differs/);
});
