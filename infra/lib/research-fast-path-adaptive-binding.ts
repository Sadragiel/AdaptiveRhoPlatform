import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {adaptiveControllerDeploymentDefinition,type AdaptiveControllerDeployment} from './adaptive-controller-deployment.js';
import {adaptiveHostReleaseEnvironment} from './adaptive-host-release-template.js';
import {adaptiveRegistryDeployment,parseAdaptiveRegistryProfile,type AdaptiveRegistryProfile} from './adaptive-registered-hosts.js';
import {encodeAdaptiveLaunchInlineCapsule,parseAdaptiveLaunchReference} from './adaptive-launch-host.js';
import {adaptiveOperationalIam} from './adaptive-operational-iam.js';
import {adaptiveWorkerEvidenceHashes} from './adaptive-dp-iam.js';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'};
const hostNames=['controller','gateway','watchdog','completion'] as const;
const title=(value:string)=>value[0].toUpperCase()+value.slice(1);
const ref=(id:string)=>({Ref:id});

export interface QualifiedAdaptiveHosts {
 controller:string;gateway:string;watchdog:string;completion:string;
}

/** Atomic preparation deployment used by the qualified fast path. Version
 * numbers are supplied from a fresh max-version inventory and are verified
 * again from CloudFormation physical IDs before the capsule is built. This
 * keeps the campaign profile internally exact while still using one of the
 * eight approved staged deployments. */
export function planActiveAdaptiveCore(baseline:any,source:AdaptiveRegistryProfile,parentCampaign:string,adaptiveCampaign:string,
 hosts:QualifiedAdaptiveHosts,deadline:number,platformImage:string,watchdogImage:string){
 const version=(arn:string)=>arn.split(':').at(-1)!;
 const target=targetAdaptiveProfile(source,parentCampaign,adaptiveCampaign);
 target.controller.functionVersion=version(hosts.controller);target.gateway.functionVersion=version(hosts.gateway);target.watchdog.functionVersion=version(hosts.watchdog);
 target.controller.executionName=adaptiveCampaign;
 const validated=parseAdaptiveRegistryProfile(JSON.stringify(target),hash(target));
 return projectActiveAdaptiveCore(baseline,validated,hosts,deadline,platformImage,watchdogImage);
}

export function projectActiveAdaptiveCore(baseline:any,target:AdaptiveRegistryProfile,hosts:QualifiedAdaptiveHosts,
 deadline:number,platformImage:string,watchdogImage:string){
 const hostPlan=planActiveAdaptiveHosts(baseline,target,platformImage,watchdogImage);
 const controllerPlan=planActiveAdaptiveController(hostPlan.template,target,hosts,deadline);
 return {...controllerPlan,profile:target,deadline,hostVersionLogicalIds:hostPlan.versionLogicalIds,
  modified:[...new Set([...hostPlan.modified,...controllerPlan.modified])],added:[...hostPlan.added,...controllerPlan.added],
  beforeTemplateHash:hostPlan.beforeTemplateHash,afterTemplateHash:hash(controllerPlan.template)};
}

export function targetAdaptiveProfile(source:AdaptiveRegistryProfile,parentCampaign:string,adaptiveCampaign:string):AdaptiveRegistryProfile{
 const target=structuredClone(source);
 target.parentCampaign=parentCampaign;target.adaptiveCampaign=adaptiveCampaign;
 target.controller.executionName=adaptiveCampaign;
 return parseAdaptiveRegistryProfile(JSON.stringify(target),hash(target));
}

/** Bind a replacement to the actual retained ECS revision readback. Only the
 * worker digest and task revision change. Code and .NET worker pins stay exact. */
export function adoptQualifiedAdaptiveWorkerRevision(source:AdaptiveRegistryProfile,receipt:any):AdaptiveRegistryProfile{
 assert.deepEqual(Object.keys(receipt).sort(),[
  'schemaVersion','oldTaskDefinition','oldImageDigest','taskDefinition','imageDigest','manifestSha256','taskTemplateHash',
 ].sort());
 assert.equal(receipt.schemaVersion,'research-fast-path.adaptive-worker-renewal.1');
 assert.equal(receipt.oldTaskDefinition,source.runtime.taskDefinition);
 assert.equal(receipt.oldImageDigest,source.runtime.imageDigest);
 for(const field of ['imageDigest','manifestSha256','taskTemplateHash'])assert.match(receipt[field],/^sha256:[a-f0-9]{64}$/);
 assert.notEqual(receipt.imageDigest,source.runtime.imageDigest);
 assert.notEqual(receipt.taskDefinition,source.runtime.taskDefinition);
 const next=structuredClone(source);
 next.runtime.taskDefinition=receipt.taskDefinition;
 next.runtime.imageDigest=receipt.imageDigest;
 // The ECS receipt pins deployment identity. Worker inventory is bound from the image manifest.
 return parseAdaptiveRegistryProfile(JSON.stringify(next),hash(next));
}

/** Bind cloud and local projections to the same exact worker inventory. */
export function bindQualifiedAdaptiveWorkerEvidence(profile:AdaptiveRegistryProfile,evidence:unknown){
 const hashes=adaptiveWorkerEvidenceHashes(evidence,profile.runtime);
 return {profile:{...profile,runtimeInventoryHash:hashes.runtimeInventoryHash},...hashes};
}

/** First campaign-renewal stage. It only changes the four campaign selectors
 * installed in the registered hosts and publishes retained versions. Runtime
 * IAM, aliases, schedules, workflow and launch stay on the prior campaign until
 * the later qualified stages have produced exact numeric versions. */
export function planActiveAdaptiveHosts(baseline:any,profile:AdaptiveRegistryProfile,platformImage:string,watchdogImage:string,includeImageIdentity=false){
 assert(baseline?.Resources);assert.match(platformImage,/^sha256:[a-f0-9]{64}$/);assert.match(watchdogImage,/^sha256:[a-f0-9]{64}$/);
 const deployment=adaptiveRegistryDeployment(profile),next=structuredClone(baseline),suffix=hash(includeImageIdentity?{deployment,platformImage,watchdogImage}:deployment).slice(7,23),versions:any={};
 for(const role of hostNames){
  const stem='Adaptive'+title(role),fn=next.Resources[stem+'Function'];assert.equal(fn?.Type,'AWS::Lambda::Function');
  const previous=fn.Properties.Environment?.Variables;assert(previous&&Object.keys(previous).length===2,`${role} profile absent`);
  fn.Properties.Environment={Variables:adaptiveHostReleaseEnvironment(role,deployment,platformImage)};
  const id=stem+'CampaignVersion'+suffix;assert(!next.Resources[id]);
  next.Resources[id]={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref(stem+'Function'),Description:`Qualified ${profile.parentCampaign} ${role} host`}};
  versions[role]=id;
  const expectedImage=role==='watchdog'?watchdogImage:platformImage;
  const repository=`${profile.runtime.cluster.split(':')[4]}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers`;
  assert.match(fn.Properties.Code?.ImageUri??'',new RegExp(`^${repository.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}@sha256:[a-f0-9]{64}$`),`${role} image repository drift`);
  fn.Properties.Code.ImageUri=`${repository}@${expectedImage}`;
 }
 return {template:next,profile:deployment,versionLogicalIds:versions,modified:hostNames.map(r=>'Adaptive'+title(r)+'Function'),
  added:Object.values(versions),removed:[],beforeTemplateHash:hash(baseline),afterTemplateHash:hash(next)};
}

/** Second campaign-renewal stage. Exact Lambda versions must come from the
 * previous stage readback; no numeric version is predicted. */
export function planActiveAdaptiveController(baseline:any,source:AdaptiveRegistryProfile,hosts:QualifiedAdaptiveHosts,deadline:number){
 for(const arn of Object.values(hosts))assert.match(arn,/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-adaptive-(?:controller|gateway|watchdog|completion):[1-9][0-9]*$/);
 assert(Number.isSafeInteger(deadline)&&deadline>0);
 const version=(arn:string)=>arn.split(':').at(-1)!;
 const profile=parseAdaptiveRegistryProfile(JSON.stringify({...source,controller:{...source.controller,functionVersion:version(hosts.controller)},
  gateway:{...source.gateway,functionVersion:version(hosts.gateway)},watchdog:{functionVersion:version(hosts.watchdog)}}),
  hash({...source,controller:{...source.controller,functionVersion:version(hosts.controller)},gateway:{...source.gateway,functionVersion:version(hosts.gateway)},watchdog:{functionVersion:version(hosts.watchdog)}}));
 const old=baseline.Resources.AdaptiveControllerWorkflow,role=baseline.Resources.AdaptiveControllerWorkflowRole;
 assert.equal(old?.Type,'AWS::StepFunctions::StateMachine');assert.equal(role?.Type,'AWS::IAM::Role');
 const sourceDefinition=old.Properties.Definition,maximumTicks=Object.keys(sourceDefinition.States).filter(x=>/^Tick[0-9]+$/.test(x)).length;
 const scheduler={intervalSeconds:sourceDefinition.States.Wait0.Seconds,taskTimeoutSeconds:sourceDefinition.States.Tick0.TimeoutSeconds,workflowTimeoutSeconds:sourceDefinition.TimeoutSeconds};
 const completionTimeoutSeconds=sourceDefinition.States.CompleteAdaptive.TimeoutSeconds;
 const tickOutput=String(sourceDefinition.States.Tick0.Output),costHash=/costEvidenceHash = "(sha256:[a-f0-9]{64})"/.exec(tickOutput)?.[1],max=/estimatedCostMicroUsd <= ([0-9]+)/.exec(tickOutput)?.[1];
 assert(costHash&&max,'historical controller bounds absent');
 const plan:AdaptiveControllerDeployment={schemaVersion:'14B.adaptive-controller-deployment.1',profile,completionFunctionArn:hosts.completion,deadline,maximumTicks,
  costEvidenceHash:costHash,maximumMicroUsd:Number(max),scheduler,completionTimeoutSeconds};
 const built=adaptiveControllerDeploymentDefinition(plan),next=structuredClone(baseline),id='AdaptiveControllerWorkflowVersion';
 next.Resources.AdaptiveControllerWorkflow.Properties.Definition=built.definition;
 const policy=next.Resources.AdaptiveControllerWorkflowRole.Properties.Policies;assert.equal(policy.length,1);assert.equal(policy[0].PolicyName,'InvokePinnedAdaptiveHostsOnly');
 policy[0].PolicyDocument.Statement[0].Resource=[hosts.controller,hosts.completion];
 // The baseline already owns the revision-bound retained version. Updating the
 // workflow causes CloudFormation to replace that exact logical resource and
 // retain its historical physical version. Adding a second revision-bound
 // version in the same update races the legacy dependency and both resources
 // try to claim the same Step Functions version number.
 const existing=next.Resources[id];assert.equal(existing?.Type,'AWS::StepFunctions::StateMachineVersion');
 assert.deepEqual(existing.Properties,{StateMachineArn:ref('AdaptiveControllerWorkflow'),StateMachineRevisionId:{'Fn::GetAtt':['AdaptiveControllerWorkflow','StateMachineRevisionId']}});
 assert.equal(existing.DeletionPolicy,'Retain');assert.equal(existing.UpdateReplacePolicy,'Retain');
 return {template:next,plan,workflowVersionLogicalId:id,modified:['AdaptiveControllerWorkflow','AdaptiveControllerWorkflowRole'],added:[],removed:[],beforeTemplateHash:hash(baseline),afterTemplateHash:hash(next)};
}

/** Final adaptive subphase, designed to be composed into the validator stage.
 * It installs the immutable capsule reference, switches aliases/schedule to
 * exact readback versions and renews only campaign/configuration-bound inline
 * policy values. */
export function applyActiveAdaptiveLaunchBinding(template:any,input:{source:AdaptiveRegistryProfile;target:AdaptiveRegistryProfile;configurationHash:string;
 sourceConfigurationHash:string;hosts:QualifiedAdaptiveHosts;controllerWorkflowArn:string;launchReference:string;launchCapsuleRaw:string;month:string;platformImageDigest:string;
 workerAssemblySha256?:string}){
 parseAdaptiveLaunchReference(input.launchReference);const inlineCapsule=encodeAdaptiveLaunchInlineCapsule(input.launchReference,input.launchCapsuleRaw);
 assert.match(input.controllerWorkflowArn,/^arn:aws:states:us-east-1:[0-9]{12}:stateMachine:adaptive-rho-dev-adaptive-controller:[1-9][0-9]*$/);
 assert.match(input.sourceConfigurationHash,/^sha256:[a-f0-9]{64}$/);assert.match(input.platformImageDigest,/^sha256:[a-f0-9]{64}$/);assert.notEqual(input.sourceConfigurationHash,input.configurationHash);
 const next=structuredClone(template),r=next.Resources;
 const docs=adaptiveOperationalIam({profile:input.target,configurationHash:input.configurationHash,month:input.month,
  controllerWorkflowArn:input.controllerWorkflowArn,launchReference:input.launchReference,
  ...(input.workerAssemblySha256===undefined?{}:{workerAssemblySha256:input.workerAssemblySha256})});
 const install=(role:string,document:any)=>{const policies=r['Adaptive'+role+'Role']?.Properties?.Policies;assert(Array.isArray(policies));
  const bounded=policies.find((x:any)=>x.PolicyName==='BoundedAdaptiveRuntime');assert(bounded,`${role} bounded policy absent`);bounded.PolicyDocument=document;};
 install('Controller',docs.controller);install('Gateway',docs.gateway);install('Completion',docs.completion);install('Launch',docs.launch);install('Worker',docs.worker);
 const watchdogPolicies=r.AdaptiveWatchdogRole?.Properties?.Policies;assert(Array.isArray(watchdogPolicies));
 const watchdog=watchdogPolicies.find((x:any)=>x.PolicyName==='BoundedAdaptiveRuntime');assert(watchdog,'Watchdog bounded policy absent');
 const replacedSids=new Set(docs.watchdogAdditional.Statement.map((x:any)=>x.Sid));
 const cleanup=watchdog.PolicyDocument.Statement.filter((x:any)=>!replacedSids.has(x.Sid));
 assert(cleanup.some((x:any)=>x.Action?.includes('dynamodb:Scan')),'watchdog cleanup scan absent');
 assert(cleanup.some((x:any)=>x.Action?.includes('ecs:StopTask')),'watchdog stop right absent');
 assert(!cleanup.some((x:any)=>x.Action?.includes('ecs:RunTask')),'watchdog must not run tasks');
 watchdog.PolicyDocument={Version:'2012-10-17',Statement:[...structuredClone(cleanup),...docs.watchdogAdditional.Statement]};
 const launch=r.AdaptiveLaunchFunction;assert.equal(launch.Type,'AWS::Lambda::Function');
 const repository=`${input.target.runtime.cluster.split(':')[4]}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers`;
 assert.match(launch.Properties.Code?.ImageUri??'',new RegExp(`^${repository.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}@sha256:[a-f0-9]{64}$`),'launch image repository drift');
 launch.Properties.Code.ImageUri=`${repository}@${input.platformImageDigest}`;
 launch.Properties.Environment={Variables:{ADAPTIVE_RHO_LAUNCH_CAPSULE:inlineCapsule}};
 const suffix=hash(inlineCapsule).slice(7,23),launchVersion='AdaptiveLaunchCampaignVersion'+suffix;assert(!r[launchVersion]);
 r[launchVersion]={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref('AdaptiveLaunchFunction'),Description:`Qualified ${input.target.parentCampaign} adaptive launch`}};
 const version=(arn:string)=>arn.split(':').at(-1)!;
 r.AdaptiveGatewayAlias.Properties.FunctionVersion=version(input.hosts.gateway);
 const watchdogArn=input.hosts.watchdog;r.WatchdogScheduleC50FCB48.Properties.Targets[0].Arn=watchdogArn;
 r.AdaptiveWatchdogAsyncInvokeConfig.Properties.Qualifier=version(watchdogArn);
 r.AdaptiveWatchdogSchedulePermission.Properties.FunctionName=watchdogArn;
 const launchPolicy=r.AdaptiveLaunchRole.Properties.Policies.find((x:any)=>x.PolicyName==='BoundedAdaptiveRuntime').PolicyDocument;
 const capsule=parseAdaptiveLaunchReference(input.launchReference),read=launchPolicy.Statement.find((x:any)=>x.Sid==='ReadPinnedLaunchCapsule');assert(read);
 read.Resource=`arn:aws:s3:::${input.target.runtime.bucket}/${capsule.key}`;read.Condition.StringEquals['s3:VersionId']=capsule.version;
 return {template:next,launchVersionLogicalId:launchVersion,modified:['AdaptiveLaunchFunction','AdaptiveGatewayAlias','WatchdogScheduleC50FCB48','AdaptiveWatchdogAsyncInvokeConfig','AdaptiveWatchdogSchedulePermission',
  ...['Controller','Gateway','Watchdog','Completion','Launch','Worker'].map(x=>'Adaptive'+x+'Role')],added:[launchVersion],removed:[]};
}
