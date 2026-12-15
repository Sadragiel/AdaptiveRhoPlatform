import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {adaptiveHostReleaseEnvironment,adaptiveReleaseHosts} from '../lib/adaptive-host-release-template.js';
import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {patchAdaptiveWorkerImage,patchAdaptiveRuntimeHosts,inspectAdaptiveWorkerRenewal,inspectAdaptivePublishedImage,inspectAdaptiveRuntimeWorkflowDefinitions,adaptiveRuntimeDetailedWorkflowArtifacts,reviewAdaptiveRuntimeRenewal} from '../lib/adaptive-runtime-renewal.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),a='000000000000',host=hash('NEW_HOST_MANIFEST'),worker=hash('NEW_WORKER_MANIFEST');
function fixture(){
 const dir=resolve(__dirname,'../../artifacts/step14b/adaptive-retained-host-release-20260917'),
  read=(n:string)=>JSON.parse(readFileSync(resolve(dir,n+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',a)),b=read('template.redacted'),proof=read('verified'),
  old=adaptiveRegistryDeployment(proof.readback.profile),next=structuredClone(old);
 for(const role of adaptiveReleaseHosts)b.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.Environment={Variables:adaptiveHostReleaseEnvironment(role,old,adaptiveHostReleasePin.platform)};
 next.runtime.taskDefinition=next.runtime.taskDefinition.replace(/:[0-9]+$/,':47');next.runtime.imageDigest=worker;next.runtimeInventoryHash=hash('REBUILT_INVENTORY');
 const receipt={taskDefinition:next.runtime.taskDefinition,imageDigest:worker,oldRevisionActive:true,launchAuthorized:false};
 return {b,old,next,receipt};
}
test('worker revision renewal changes only image and preserves all old resources/outputs',()=>{
 const t=fixture(),r=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),restore=structuredClone(r.template);
 assert.deepEqual(r.modified,['AdaptiveWorkerTask']);assert.deepEqual(r.retainedReplacements,['AdaptiveWorkerTask']);assert.equal(r.deployAuthorized,false);
 restore.Resources.AdaptiveWorkerTask=t.b.Resources.AdaptiveWorkerTask;assert.deepEqual(restore,t.b);
});
test('host renewal preserves versions, alias, task, IAM, schedules and uses actual worker revision',()=>{
 const t=fixture(),task=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),
  r=patchAdaptiveRuntimeHosts(task.template,hash(task.template),t.old,t.next,adaptiveHostReleasePin.platform,host,t.receipt),restore=structuredClone(r.template);
 assert.equal(r.added.length,4);assert.equal(r.modified.length,4);assert.equal(r.launchAuthorized,false);
 for(const id of r.added){assert.equal(r.template.Resources[id].DeletionPolicy,'Retain');assert.equal(r.template.Resources[id].UpdateReplacePolicy,'Retain');delete restore.Resources[id];}
 for(const id of r.modified){assert.equal(r.template.Resources[id].Properties.ReservedConcurrentExecutions,0);restore.Resources[id]=task.template.Resources[id];}
 assert.deepEqual(restore,task.template);assert.match(JSON.stringify(r.template.Resources.AdaptiveControllerFunction.Properties.Environment),/:47/);
});
for(const kind of ['baseline','active','permissions','alias','retention','campaign','network','old-image','old-env','task-receipt'])test('renewal refuses '+kind,()=>{
 const t=fixture(),r=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),b=r.template;
 if(kind==='active')b.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions=1;
 if(kind==='permissions')b.Resources.AdaptiveWorkerRole.Properties.Policies=[{}];
 if(kind==='alias')b.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion='9';
 if(kind==='retention')delete b.Resources.AdaptiveWorkerTask.UpdateReplacePolicy;
 if(kind==='campaign')t.next.parentCampaign='v2-other';if(kind==='network')t.next.runtime.subnetIds=['subnet-'+'a'.repeat(17)];
 if(kind==='old-image')b.Resources.AdaptiveGatewayFunction.Properties.Code.ImageUri+='other';
 if(kind==='old-env')b.Resources.AdaptiveGatewayFunction.Properties.Environment.Variables.EXTRA='other';
 if(kind==='task-receipt')t.receipt.taskDefinition=t.old.runtime.taskDefinition;
 assert.throws(()=>patchAdaptiveRuntimeHosts(b,kind==='baseline'?hash('wrong'):hash(b),t.old,t.next,adaptiveHostReleasePin.platform,host,t.receipt));
});
function taskSnapshots(){const t=fixture(),taskDefinition={taskDefinitionArn:t.old.runtime.taskDefinition,revision:Number(t.old.runtime.taskDefinition.split(':').at(-1)),status:'ACTIVE',
 family:'adaptive-rho-dev-adaptive-execution',cpu:'1024',memory:'2048',compatibilities:['EC2','MANAGED_INSTANCES','FARGATE'],taskRoleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-worker`,
 executionRoleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-task-execution`,containerDefinitions:[{name:'worker',image:`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${t.old.runtime.imageDigest}`,command:['--adaptive-worker'],stopTimeout:30}]},
 before={taskDefinition,tags:[{key:'Project',value:'AdaptiveRhoPlatform'}]},after=structuredClone(before);
 after.taskDefinition.taskDefinitionArn=t.next.runtime.taskDefinition;after.taskDefinition.revision=47;after.taskDefinition.containerDefinitions[0].image=after.taskDefinition.containerDefinitions[0].image.replace(t.old.runtime.imageDigest,worker);
 return{...t,before,after};}
test('task readback adopts actual revision47 and rejects any operational drift or lost retention',()=>{
 const t=taskSnapshots();t.after.taskDefinition.compatibilities=['EC2','FARGATE','MANAGED_INSTANCES'];
 assert.equal(inspectAdaptiveWorkerRenewal(a,t.old.runtime.imageDigest,worker,t.before,t.after).taskDefinition,t.next.runtime.taskDefinition);
 for(const mutation of [(s:any)=>s.taskDefinition.cpu='2048',(s:any)=>s.taskDefinition.containerDefinitions[0].command=['other'],(s:any)=>s.tags=[],(s:any)=>s.taskDefinition.status='INACTIVE',(s:any)=>s.taskDefinition.compatibilities=['EC2','FARGATE']]){
  const bad=structuredClone(t.after);mutation(bad);assert.throws(()=>inspectAdaptiveWorkerRenewal(a,t.old.runtime.imageDigest,worker,t.before,bad));}
 t.before.taskDefinition.status='INACTIVE';assert.throws(()=>inspectAdaptiveWorkerRenewal(a,t.old.runtime.imageDigest,worker,t.before,t.after));
});
test('ECR manifest binds independent frozen platform/config pins; index or wrong digest fails',()=>{
 const config=hash('CONFIG_FROM_MANIFEST'),manifest={schemaVersion:2,mediaType:'application/vnd.oci.image.manifest.v1+json',config:{digest:config,size:42},layers:[{digest:hash('layer'),size:500}]},raw=JSON.stringify(manifest),
 pins={platformDigest:contentHash(Buffer.from(raw)),configDigest:config};
 const result=inspectAdaptivePublishedImage(raw,pins);assert.equal(result.platformDigest,contentHash(Buffer.from(raw)));assert.notEqual(result.platformDigest,config);
 assert.throws(()=>inspectAdaptivePublishedImage(raw,{...pins,configDigest:hash('wrong')}));
 assert.throws(()=>inspectAdaptivePublishedImage(raw,{...pins,platformDigest:config}));
 manifest.mediaType='application/vnd.oci.image.index.v1+json';const index=JSON.stringify(manifest);assert.throws(()=>inspectAdaptivePublishedImage(index,{...pins,platformDigest:contentHash(Buffer.from(index))}));
});
function changes(phase:any){return {ChangeSetId:'SYNTHETIC',StackId:'SYNTHETIC_STACK',StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
 Changes:[...phase.modified.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:phase.template.Resources[id].Type,Action:'Modify',Replacement:id==='AdaptiveWorkerTask'?'True':'False',Scope:['Properties'],
 Details:[{Target:{Attribute:'Properties',Name:id==='AdaptiveWorkerTask'?'ContainerDefinitions':'Code',RequiresRecreation:id==='AdaptiveWorkerTask'?'Always':'Never'}}]}})),
 ...phase.added.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::Lambda::Version',Action:'Add'}}))]};}
test('both change-set views and full template are required; hidden dependent effects fail closed',()=>{
 const t=fixture(),task=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),hosts=patchAdaptiveRuntimeHosts(task.template,hash(task.template),t.old,t.next,adaptiveHostReleasePin.platform,host,t.receipt);
 for(const phase of [task,hosts]){const cs=changes(phase);assert.equal(reviewAdaptiveRuntimeRenewal(cs,cs,phase.template,phase).reviewPassed,true);
  for(const mutate of [(c:any)=>c.Changes.push(c.Changes[0]),(c:any)=>c.Changes[0].ResourceChange.Replacement='False',
   (c:any)=>c.Changes[0].ResourceChange.Details[0].Target.Name='Role',(c:any)=>c.NextToken='another-page']){
   const bad=structuredClone(cs);mutate(bad);if(JSON.stringify(bad)!==JSON.stringify(cs))assert.throws(()=>reviewAdaptiveRuntimeRenewal(cs,bad,phase.template,phase));}
  assert.throws(()=>reviewAdaptiveRuntimeRenewal(cs,cs,{...phase.template,Metadata:{unreviewed:true}},phase));
 }
});
test('worker-image accepts only live-proven opaque workflow Definition artifacts in detailed view',()=>{
 const t=fixture(),phase=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),standard=changes(phase),detailed=structuredClone(standard),inventory:any={},snapshots:any={};
 for(const id of adaptiveRuntimeDetailedWorkflowArtifacts){const resource=t.b.Resources[id],arn=`arn:aws:states:us-east-1:${a}:stateMachine:${resource.Properties.StateMachineName}`;
  inventory[id]={type:resource.Type,physicalId:arn};snapshots[id]={stateMachineArn:arn,status:'ACTIVE',type:'STANDARD',definition:JSON.stringify(resource.Properties.Definition)};
  detailed.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:resource.Type,Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:'Definition',RequiresRecreation:'Never',BeforeValue:'(Truncated-Signature):'+'1'.repeat(64),AfterValue:'(Truncated-Signature):'+'2'.repeat(64)},Evaluation:'Static',ChangeSource:'DirectModification'}]}});
 }
 const proof=inspectAdaptiveRuntimeWorkflowDefinitions(a,t.b,phase.template,inventory,snapshots);
 assert.deepEqual(proof.verifiedIds,[...adaptiveRuntimeDetailedWorkflowArtifacts]);
 assert.equal(reviewAdaptiveRuntimeRenewal(standard,detailed,phase.template,phase,proof.verifiedIds).reviewPassed,true);
 assert.throws(()=>reviewAdaptiveRuntimeRenewal(standard,detailed,phase.template,phase));
 for(const mutation of [(v:any)=>v.ScientificV2LaunchWorkflow.definition='{}',(v:any)=>v.ScientificV2FinalizerCompanion.status='DELETING']){
  const bad=structuredClone(snapshots);mutation(bad);assert.throws(()=>inspectAdaptiveRuntimeWorkflowDefinitions(a,t.b,phase.template,inventory,bad));}
 const bad=structuredClone(detailed);bad.Changes.at(-1).ResourceChange.Details[0].Target.Name='RoleArn';
 assert.throws(()=>reviewAdaptiveRuntimeRenewal(standard,bad,phase.template,phase,proof.verifiedIds));
});
test('host renewal accepts only exact retained URL/task dependency effects plus live-proven workflow artifacts',()=>{
 const t=fixture(),task=patchAdaptiveWorkerImage(t.b,hash(t.b),a,t.old.runtime.imageDigest,worker),
  phase=patchAdaptiveRuntimeHosts(task.template,hash(task.template),t.old,t.next,adaptiveHostReleasePin.platform,host,t.receipt),
  standard=changes(phase),detailed=structuredClone(standard),inventory:any={},snapshots:any={};
 const dependency=(id:string,type:string,name:string,cause:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:type,Action:'Modify',Replacement:'Conditional',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:name,RequiresRecreation:'Always'},Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:cause}]}});
 standard.Changes.push(dependency('AdaptiveGatewayUrl','AWS::Lambda::Url','TargetFunctionArn','AdaptiveGatewayFunction.Arn'),dependency('AdaptiveWorkerTask','AWS::ECS::TaskDefinition','ContainerDefinitions','AdaptiveGatewayUrl.FunctionUrl'));
 detailed.Changes=structuredClone(standard.Changes);
 for(const id of adaptiveRuntimeDetailedWorkflowArtifacts){const resource=task.template.Resources[id],arn=`arn:aws:states:us-east-1:${a}:stateMachine:${resource.Properties.StateMachineName}`;
  inventory[id]={type:resource.Type,physicalId:arn};snapshots[id]={stateMachineArn:arn,status:'ACTIVE',type:'STANDARD',definition:JSON.stringify(resource.Properties.Definition)};
  detailed.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:resource.Type,Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:'Definition',RequiresRecreation:'Never',BeforeValue:'(Truncated-Signature):'+'3'.repeat(64),AfterValue:'(Truncated-Signature):'+'4'.repeat(64)},Evaluation:'Static',ChangeSource:'DirectModification'}]}});
 }
 const proof=inspectAdaptiveRuntimeWorkflowDefinitions(a,task.template,phase.template,inventory,snapshots);
 assert.equal(reviewAdaptiveRuntimeRenewal(standard,detailed,phase.template,phase,proof.verifiedIds).reviewPassed,true);
 for(const mutation of [
  (s:any,d:any)=>s.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveGatewayUrl').ResourceChange.Details[0].CausingEntity='Other.Arn',
  (s:any,d:any)=>s.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveWorkerTask').ResourceChange.Replacement='True',
  (s:any,d:any)=>d.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2LaunchWorkflow').ResourceChange.Details[0].Target.Name='RoleArn',
 ]){const s=structuredClone(standard),d=structuredClone(detailed);mutation(s,d);assert.throws(()=>reviewAdaptiveRuntimeRenewal(s,d,phase.template,phase,proof.verifiedIds));}
 assert.throws(()=>reviewAdaptiveRuntimeRenewal(standard,detailed,phase.template,phase));
});
