/** Offline renewal of the already installed, DISABLED adaptive runtime.
 * No SDK, publication, activation or version arithmetic. Every phase consumes
 * the current full template; physical revisions come only from readback. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {adaptiveHostReleaseEnvironment,adaptiveReleaseHosts} from './adaptive-host-release-template.js';
import {parseAdaptiveRegistryDeployment,type AdaptiveRegistryDeploymentProfile} from './adaptive-registered-hosts.js';
import {adoptApprovedAdaptiveTiming,type AdaptiveTimingDecisionInputs} from './adaptive-approved-timing.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'};
export const adaptiveRuntimeDetailedWorkflowArtifacts=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const;
const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
 Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
function digest(s:string){assert.equal(typeof s,'string');assert.equal(s.length,71);assert.match(s,/^sha256:[a-f0-9]{64}$/);}
function image(account:string,pin:string){digest(pin);assert.match(account,/^[0-9]{12}$/);assert.equal(account.length,12);
 return `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${pin}`;}
function base(b:any,pin:string){assert.equal(hash(b),pin);assert(b.Resources);assert(!b.Resources.AdaptiveLaunchFunction,'renewal after activation is outside this phase');
 assert.deepEqual(b.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion,{'Fn::GetAtt':['AdaptiveGatewayFoundationVersion','Version']});
 for(const id of ['AdaptiveWorkerTask','AdaptiveGatewayUrl']){assert.equal(b.Resources[id].DeletionPolicy,'Retain');assert.equal(b.Resources[id].UpdateReplacePolicy,'Retain');}
 assert(!b.Resources.AdaptiveWorkerRole.Properties.Policies?.length);assert(!b.Resources.AdaptiveWorkerRole.Properties.ManagedPolicyArns?.length);
 for(const role of adaptiveReleaseHosts){const stem='Adaptive'+title(role),p=b.Resources[stem+'Function']?.Properties;
  assert.equal(p.FunctionName,'adaptive-rho-dev-adaptive-'+role);assert.equal(p.PackageType,'Image');assert.equal(p.ReservedConcurrentExecutions,0);
  const r=b.Resources[stem+'Role'].Properties;assert(!r.ManagedPolicyArns?.length);assert.equal(r.Policies.length,1);
  assert(r.Policies[0].PolicyDocument.Statement.length>0);
  for(const s of r.Policies[0].PolicyDocument.Statement){assert.equal(s.Effect,'Allow');assert.deepEqual(s.Action,['logs:CreateLogStream','logs:PutLogEvents']);}
 }
 return structuredClone(b);
}
function report(b:any,n:any,phase:string,modified:string[],added:string[]){
 assert.deepEqual(Object.keys(n).sort(),Object.keys(b).sort());
 for(const k of Object.keys(b))if(k!=='Resources')assert.deepEqual(n[k],b[k]);
 assert.deepEqual(Object.keys(n.Resources).filter(k=>!Object.hasOwn(b.Resources,k)).sort(),[...added].sort());
 for(const k of Object.keys(b.Resources))if(!modified.includes(k))assert.deepEqual(n.Resources[k],b.Resources[k],k);
 return {phase,template:n,baselineHash:hash(b),templateHash:hash(n),modified,added,removed:[],
  deployAuthorized:false,activationAuthorized:false,launchAuthorized:false};
}
/** Manifest, config and index digests are distinct. Docker .Id semantics depend
 * on the image store; do NOT infer the config digest from it. Freeze both pins
 * from the local build/manifest evidence, then verify exact ECR manifest bytes.
 * ECR readback must also prove repository/tag identity. */
export function inspectAdaptivePublishedImage(manifestRaw:string,expected:{platformDigest:string;configDigest:string}){
 assert.deepEqual(Object.keys(expected).sort(),['configDigest','platformDigest']);
 digest(expected.configDigest);digest(expected.platformDigest);assert.equal(contentHash(Buffer.from(manifestRaw)),expected.platformDigest);
 const m=JSON.parse(manifestRaw);assert.equal(m.schemaVersion,2);
 assert(['application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'].includes(m.mediaType));
 assert.equal(m.config?.digest,expected.configDigest);assert(Number.isSafeInteger(m.config.size)&&m.config.size>0);
 assert(Array.isArray(m.layers)&&m.layers.length>0);for(const l of m.layers){digest(l.digest);assert(Number.isSafeInteger(l.size)&&l.size>0);}
 return {...expected};
}
export function patchAdaptiveWorkerImage(b:any,pin:string,account:string,oldImage:string,newImage:string){
 const n=base(b,pin),t=n.Resources.AdaptiveWorkerTask;assert.notEqual(oldImage,newImage);
 assert.equal(t.Type,'AWS::ECS::TaskDefinition');assert.equal(t.Properties.Family,'adaptive-rho-dev-adaptive-execution');
 assert.equal(t.Properties.ContainerDefinitions.length,1);assert.equal(t.Properties.ContainerDefinitions[0].Name,'worker');
 assert.equal(t.Properties.ContainerDefinitions[0].Image,image(account,oldImage));t.Properties.ContainerDefinitions[0].Image=image(account,newImage);
 return {...report(b,n,'adaptive-worker-image',['AdaptiveWorkerTask'],[]),retainedReplacements:['AdaptiveWorkerTask'],requiresObservedTaskArn:true};
}
/** Compare a fresh full DescribeTaskDefinition before/after, not a hand-picked
 * projection. AWS registration metadata changes; all operational fields/tags
 * must stay identical except image. Both old/new revisions must remain ACTIVE. */
export function inspectAdaptiveWorkerRenewal(account:string,oldImage:string,newImage:string,before:any,after:any){
 const pattern=new RegExp(`^arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:[1-9][0-9]*$`);
 for(const s of [before,after]){const t=s.taskDefinition;assert(t);assert.equal(t.status,'ACTIVE');
  assert.equal(t.family,'adaptive-rho-dev-adaptive-execution');assert.match(t.taskDefinitionArn,pattern);assert(!/[\r\n]/.test(t.taskDefinitionArn));
  assert.equal(String(t.revision),t.taskDefinitionArn.split(':').at(-1));assert.equal(t.containerDefinitions.length,1);
  assert.equal(t.containerDefinitions[0].name,'worker');assert.equal(t.taskRoleArn,`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`);
  assert.equal(t.executionRoleArn,`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`);
 }
 assert.notEqual(after.taskDefinition.taskDefinitionArn,before.taskDefinition.taskDefinitionArn);
 assert.equal(before.taskDefinition.containerDefinitions[0].image,image(account,oldImage));
 assert.equal(after.taskDefinition.containerDefinitions[0].image,image(account,newImage));
 const project=(s:any)=>{const n=structuredClone(s);for(const k of ['taskDefinitionArn','revision','registeredAt','registeredBy'])delete n.taskDefinition[k];
  n.taskDefinition.containerDefinitions[0].image='REVIEWED_IMAGE_ONLY';
  // ECS infers this set and can return the same capabilities in a different order.
  n.taskDefinition.compatibilities?.sort();
  if(n.tags)n.tags.sort((a:any,b:any)=>a.key.localeCompare(b.key));delete n.$metadata;return n;};
 assert.deepEqual(project(after),project(before),'worker operational configuration changed');
 return {taskDefinition:after.taskDefinition.taskDefinitionArn,imageDigest:newImage,oldRevisionActive:true,launchAuthorized:false};
}
/** CloudFormation's property-value view may report opaque Definition signature
 * changes even when both the full template and the deployed ASL are unchanged.
 * Accept that API artifact only after a fresh, exact live-definition readback. */
export function inspectAdaptiveRuntimeWorkflowDefinitions(account:string,before:any,proposed:any,inventory:Record<string,{type:string;physicalId:string}>,snapshots:Record<string,any>){
 assert.match(account,/^[0-9]{12}$/);assert.deepEqual(Object.keys(snapshots).sort(),[...adaptiveRuntimeDetailedWorkflowArtifacts].sort());
 const verified:Record<string,string>={};
 for(const id of adaptiveRuntimeDetailedWorkflowArtifacts){const resource=before.Resources[id],next=proposed.Resources[id],snapshot=snapshots[id];
  assert.equal(resource.Type,'AWS::StepFunctions::StateMachine');assert.deepEqual(next,resource,'workflow template changed');
  const name=resource.Properties.StateMachineName,arn=`arn:aws:states:us-east-1:${account}:stateMachine:${name}`;
  assert.equal(inventory[id]?.type,resource.Type);assert.equal(inventory[id]?.physicalId,arn);assert.equal(snapshot.stateMachineArn,arn);
  assert.equal(snapshot.status,'ACTIVE');assert.equal(snapshot.type,'STANDARD');assert.equal(typeof snapshot.definition,'string');
  const live=JSON.parse(snapshot.definition);assert.deepEqual(live,resource.Properties.Definition,'live workflow definition drift');
  verified[id]=hash(canonical(live));
 }
 return {verifiedIds:[...adaptiveRuntimeDetailedWorkflowArtifacts],definitionHashes:verified};
}
/** Rebind four hosts only AFTER worker revision readback and inventory renewal.
 * The expected old environment is regenerated from the reviewed old profile;
 * permits no opportunistic campaign, role, network, command or timing changes. */
export function patchAdaptiveRuntimeHosts(b:any,pin:string,oldProfile:AdaptiveRegistryDeploymentProfile,newProfile:AdaptiveRegistryDeploymentProfile,
 oldHostImage:string,newHostImage:string,observedWorker:ReturnType<typeof inspectAdaptiveWorkerRenewal>,timingDecision?:AdaptiveTimingDecisionInputs){
 for(const p of [oldProfile,newProfile]){assert.equal(p.schemaVersion,'14B.adaptive-registry-deployment.2');parseAdaptiveRegistryDeployment(JSON.stringify(p),hash(p));assert.equal(p.executionEnvironment,'aws');}
 assert.notEqual(oldHostImage,newHostImage);assert.notEqual(oldProfile.runtimeInventoryHash,newProfile.runtimeInventoryHash);
 assert.notEqual(oldProfile.runtime.taskDefinition,newProfile.runtime.taskDefinition);assert.notEqual(oldProfile.runtime.imageDigest,newProfile.runtime.imageDigest);
 assert.equal(newProfile.runtime.taskDefinition,observedWorker.taskDefinition);assert.equal(newProfile.runtime.imageDigest,observedWorker.imageDigest);assert.equal(observedWorker.oldRevisionActive,true);
 const normalized=structuredClone(newProfile);normalized.runtime.taskDefinition=oldProfile.runtime.taskDefinition;normalized.runtime.imageDigest=oldProfile.runtime.imageDigest;
 normalized.runtimeInventoryHash=oldProfile.runtimeInventoryHash;
 // Explicit opt-in LOCAL decision; the default image-only renewal remains strict.
 // Other timing/network/science fields may not hitchhike on this approval.
 const timingReview=timingDecision?adoptApprovedAdaptiveTiming(timingDecision):undefined;
 if(timingReview){assert.equal(oldProfile.runtime.taskSeconds,60);assert.equal(newProfile.runtime.taskSeconds,120);
  assert.equal(oldProfile.runtime.stopGraceSeconds,30);normalized.runtime.taskSeconds=oldProfile.runtime.taskSeconds;}
 assert.deepEqual(normalized,oldProfile,'renewal exceeds runtime identity/approved dispatch deadline');
 const n=base(b,pin),account=newProfile.runtime.cluster.split(':')[4],added:string[]=[],modified:string[]=[],versionIds:Record<string,string>={};
 assert.equal(n.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image,image(account,newProfile.runtime.imageDigest));
 for(const role of adaptiveReleaseHosts){const stem='Adaptive'+title(role),fn=stem+'Function',p=n.Resources[fn].Properties;
  assert.deepEqual(p.Code,{ImageUri:image(account,oldHostImage)});
  assert.deepEqual(p.Environment,{Variables:adaptiveHostReleaseEnvironment(role,oldProfile,oldHostImage)});
  p.Code={ImageUri:image(account,newHostImage)};p.Environment={Variables:adaptiveHostReleaseEnvironment(role,newProfile,newHostImage)};
  const id=stem+'RuntimeVersion'+hash({newProfile,newHostImage}).slice(7,23);assert(!n.Resources[id]);
  n.Resources[id]={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:{Ref:fn},Description:'Paired budget-policy runtime; disabled pending reviewed cutover'}};
  added.push(id);modified.push(fn);versionIds[role]=id;
 }
 return {...report(b,n,'adaptive-runtime-hosts',modified,added),versionIds,
  ...(timingReview?{timingDecisionHash:timingReview.decisionHash,requiresBoundSixStartLaunchSpecification:true}: {})};
}
/** Full template equality plus both CloudFormation views. Reject dependent URL,
 * task or workflow modifications not already in the reviewed phase inventory. */
export function reviewAdaptiveRuntimeRenewal(standard:any,detailed:any,proposed:any,phase:ReturnType<typeof patchAdaptiveWorkerImage>|ReturnType<typeof patchAdaptiveRuntimeHosts>,verifiedUnchangedWorkflows:readonly string[]=[]){
 assert.equal(hash(phase.template),phase.templateHash);assert.deepEqual(proposed,phase.template);assert(['adaptive-worker-image','adaptive-runtime-hosts'].includes(phase.phase));
 assert(standard.ChangeSetId&&standard.StackId);assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
 const expected=[...phase.added,...phase.modified].sort(),verified=[...verifiedUnchangedWorkflows].sort(),
  retainedDependencies=phase.phase==='adaptive-runtime-hosts'?['AdaptiveGatewayUrl','AdaptiveWorkerTask']:[];
 assert.equal(new Set(verified).size,verified.length);for(const id of verified)assert(adaptiveRuntimeDetailedWorkflowArtifacts.includes(id as any));
 for(const [view,cs] of [['standard',standard],['detailed',detailed]]as const){assert.equal(cs.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');
  assert(!cs.NextToken);assert(!cs.IncludeNestedStacks);const ids=cs.Changes.map((c:any)=>c.ResourceChange.LogicalResourceId),extras=ids.filter((id:string)=>!expected.includes(id)).sort();
  assert.equal(new Set(ids).size,ids.length,'duplicate change-set resource');assert.deepEqual(ids.filter((id:string)=>expected.includes(id)).sort(),expected);
  const allowed=view==='standard'?retainedDependencies:[...retainedDependencies,...verified];
  assert.deepEqual(extras,allowed.filter(id=>ids.includes(id)).sort());
  for(const entry of cs.Changes){assert.equal(entry.Type,'Resource');const c=entry.ResourceChange,r=proposed.Resources[c.LogicalResourceId];
   assert(!c.ModuleInfo);assert.equal(c.ResourceType,r.Type);
   if(retainedDependencies.includes(c.LogicalResourceId)){
    assert.equal(phase.phase,'adaptive-runtime-hosts');assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'Conditional');assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details?.length,1);
    assert.equal(r.DeletionPolicy,'Retain');assert.equal(r.UpdateReplacePolicy,'Retain');const d=c.Details[0];assert.equal(d.Target?.Attribute,'Properties');
    assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');
    if(c.LogicalResourceId==='AdaptiveGatewayUrl'){assert.equal(r.Type,'AWS::Lambda::Url');assert.equal(d.Target?.Name,'TargetFunctionArn');assert.equal(d.Target?.RequiresRecreation,'Always');assert.equal(d.CausingEntity,'AdaptiveGatewayFunction.Arn');}
    else {assert.equal(r.Type,'AWS::ECS::TaskDefinition');assert.equal(d.Target?.Name,'ContainerDefinitions');assert.equal(d.Target?.RequiresRecreation,'Always');assert.equal(d.CausingEntity,'AdaptiveGatewayUrl.FunctionUrl');}
    continue;
   }
   if(extras.includes(c.LogicalResourceId)){assert.equal(view,'detailed');assert(verified.includes(c.LogicalResourceId));assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'False');assert.deepEqual(c.Scope,['Properties']);assert.equal(c.Details?.length,1);
    const d=c.Details[0];assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target?.Name,'Definition');assert.equal(d.Target?.RequiresRecreation,'Never');
    assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.match(d.Target?.BeforeValue,/^\(Truncated-Signature\):[a-f0-9]{64}$/);assert.match(d.Target?.AfterValue,/^\(Truncated-Signature\):[a-f0-9]{64}$/);assert.notEqual(d.Target.BeforeValue,d.Target.AfterValue);continue;}
   if(phase.added.includes(c.LogicalResourceId)){assert.equal(c.Action,'Add');assert.equal(r.Type,'AWS::Lambda::Version');assert(!c.Replacement||c.Replacement==='False');}
   else {assert.equal(c.Action,'Modify');assert.deepEqual(c.Scope,['Properties']);assert(c.Details?.length>0);
    const task=c.LogicalResourceId==='AdaptiveWorkerTask';
    assert(task?['True','Conditional'].includes(c.Replacement):c.Replacement==='False');
    if(task){assert.equal(r.DeletionPolicy,'Retain');assert.equal(r.UpdateReplacePolicy,'Retain');}
    for(const d of c.Details){assert.equal(d.Target?.Attribute,'Properties');
     assert((task?['ContainerDefinitions']:['Code','Environment']).includes(d.Target?.Name));
     assert(task?['Always','Conditionally'].includes(d.Target?.RequiresRecreation):d.Target?.RequiresRecreation==='Never');}
   }
  }
 }
 return {templateHash:phase.templateHash,changeSetId:standard.ChangeSetId,reviewPassed:true,executeAuthorized:false,launchAuthorized:false};
}
