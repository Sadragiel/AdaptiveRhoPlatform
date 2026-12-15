import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {contentHash} from './cloud-worker-contract.js';
import {adaptiveControllerDeploymentDefinition,type AdaptiveControllerDeployment} from './adaptive-controller-deployment.js';
import {inspectAdaptiveConfiguredHosts,inspectAdaptiveConfiguredHostsWithWatchdogOverlay,adaptiveReleaseHosts} from './adaptive-host-release-template.js';
import {adaptiveRegistryDeployment} from './adaptive-registered-hosts.js';
import {encodeAdaptiveLaunchInlineCapsule,parseAdaptiveLaunchInlineCapsule,parseAdaptiveLaunchReference} from './adaptive-launch-host.js';
import {adaptiveHostReleasePin} from './adaptive-host-release.js';
import {adaptiveLaunchSelf} from './adaptive-launch-capsule.js';
import {inspectApprovedAdaptiveLaunchTiming,type AdaptiveTimingDecisionInputs} from './adaptive-approved-timing.js';

const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'},
 get=(id:string,attr='Arn')=>({'Fn::GetAtt':[id,attr]}),ref=(id:string)=>({Ref:id});
export const controllerBindingIds=['AdaptiveControllerWorkflowRole','AdaptiveControllerWorkflow','AdaptiveControllerWorkflowVersion'] as const;
export const launchBindingIds=['AdaptiveLaunchRole','AdaptiveLaunchLog','AdaptiveLaunchFunction','AdaptiveLaunchOperationalVersion'] as const;
export const launchBindingRenewalIds=['AdaptiveLaunchFunction','AdaptiveLaunchOperationalVersion'] as const;
export type HostSnapshots=Parameters<typeof inspectAdaptiveConfiguredHosts>[2];
/** Existing deployed host proof is mandatory; flags or guessed counters cannot
 * substitute for qualified GetFunction/concurrency readback. Caller must obtain
 * FRESH proof before cloud work; recorded snapshots suffice only for local QA. */
const activeHostConcurrency={controller:1,gateway:2,watchdog:1,completion:1} as const;
function baseline(b:any,pin:string,plan:AdaptiveControllerDeployment,snapshots:HostSnapshots,hostImage:string,activeBaselineTemplateHash?:string,
 watchdogOverlay?:{version:string;imageDigest:string;historicalVersion:string}){
 assert.equal(hash(b),pin,'unreviewed binding baseline');assert(b.Resources);
 const active=activeBaselineTemplateHash!==undefined;
 if(watchdogOverlay)assert(active,'watchdog overlay requires active baseline');
 if(active){assert.match(activeBaselineTemplateHash,/^sha256:[a-f0-9]{64}$/);assert.equal(hash(b),activeBaselineTemplateHash,'active binding baseline is not the completed activation template');}
 const proof=structuredClone(snapshots);
 if(active)for(const role of adaptiveReleaseHosts){assert.equal(snapshots[role].concurrency.ReservedConcurrentExecutions,activeHostConcurrency[role]);
   proof[role].concurrency.ReservedConcurrentExecutions=0;}
 const observed=watchdogOverlay?
  inspectAdaptiveConfiguredHostsWithWatchdogOverlay(adaptiveRegistryDeployment(plan.profile),hostImage,proof,watchdogOverlay):
  inspectAdaptiveConfiguredHosts(adaptiveRegistryDeployment(plan.profile),hostImage,proof);
 assert.deepEqual(observed.profile,plan.profile);assert.equal(observed.completionFunctionArn,plan.completionFunctionArn);
 for(const role of adaptiveReleaseHosts){const stem='Adaptive'+role[0].toUpperCase()+role.slice(1),fn=b.Resources[stem+'Function'];
  assert.equal(fn.Properties.ReservedConcurrentExecutions,active?activeHostConcurrency[role]:0);assert.deepEqual(fn.Properties.Code,{ImageUri:snapshots[role].function.Code.ResolvedImageUri});
  assert.deepEqual(fn.Properties.Environment,snapshots[role].function.Configuration.Environment);
 }
 assert.deepEqual(b.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion,active?plan.profile.gateway.functionVersion:get('AdaptiveGatewayFoundationVersion','Version'));
 assert.equal(b.Resources.AdaptiveGatewayUrl.DeletionPolicy,'Retain');assert.equal(b.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy,'Retain');
 assert.equal(b.Resources.AdaptiveWorkerTask.DeletionPolicy,'Retain');assert.equal(b.Resources.AdaptiveWorkerTask.UpdateReplacePolicy,'Retain');
 // Before execution-cutover the worker role must still be empty.  Once the
 // full cutover chain has completed it deliberately contains the bounded
 // runtime policy; the exact completed activation template hash above is the
 // authority for that immutable active shape.  The launch renewal preserves
 // the resource byte-for-byte and must not reinterpret it as disabled state.
 if(!active)assert(!b.Resources.AdaptiveWorkerRole.Properties.Policies?.length);
 assert(!b.Resources.AdaptiveWorkerRole.Properties.ManagedPolicyArns?.length);
 return observed;
}
function addOnly(b:any,added:Record<string,any>){
 const next=structuredClone(b),known=new Set(Object.values(b.Resources).flatMap((r:any)=>['RoleName','StateMachineName','FunctionName','LogGroupName'].filter(k=>typeof r.Properties?.[k]==='string').map(k=>`${r.Type}|${k}|${r.Properties[k]}`)));
 for(const[id,r]of Object.entries(added)){assert(!Object.hasOwn(next.Resources,id),'binding already exists');
  for(const k of ['RoleName','StateMachineName','FunctionName','LogGroupName'])if(typeof r.Properties[k]==='string'){const key=`${r.Type}|${k}|${r.Properties[k]}`;assert(!known.has(key),'physical name collision');known.add(key);}next.Resources[id]=r;}
 return {template:next,added:Object.keys(added),modified:[],removed:[],launchAuthorized:false,activationAuthorized:false};
}
function preserveActiveLaunchRole(b:any,logsOnly:any){
 const role=structuredClone(b.Resources.AdaptiveLaunchRole);assert.equal(role?.Type,'AWS::IAM::Role','active launch role missing');
 const actual=structuredClone(role.Properties),expected=structuredClone(logsOnly.Properties),policies=actual.Policies;
 delete actual.Policies;delete expected.Policies;assert.deepEqual(actual,expected,'active launch role identity/trust/tags drift');
 assert(!role.Properties.ManagedPolicyArns?.length,'active launch role gained managed policy');assert.equal(policies?.length,2,'active launch role policy set changed');
 assert.deepEqual(policies[0],logsOnly.Properties.Policies[0],'active launch role logs policy changed');
 assert.equal(policies[1]?.PolicyName,'BoundedAdaptiveRuntime','active launch role bounded policy missing');
 assert.equal(policies[1]?.PolicyDocument?.Version,'2012-10-17','active launch role bounded policy version changed');
 assert(Array.isArray(policies[1]?.PolicyDocument?.Statement),'active launch role bounded policy statements changed');
 return role;
}
/** First dependent deployment: controller role, STANDARD workflow and version.
 * No host permissions/concurrency, gateway alias, parent or schedule changes. */
export function patchAdaptiveControllerBinding(b:any,pin:string,plan:AdaptiveControllerDeployment,snapshots:HostSnapshots,hostImage:string=adaptiveHostReleasePin.platform){
 baseline(b,pin,plan,snapshots,hostImage);const built=adaptiveControllerDeploymentDefinition(plan),a=plan.profile.runtime.cluster.split(':')[4],
  arn=`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller`,tags=structuredClone(b.Resources.AdaptiveControllerRole.Properties.Tags),
  role={Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-adaptive-controller-workflow',Tags:tags,
   AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'states.amazonaws.com'},Action:'sts:AssumeRole',
    Condition:{StringEquals:{'aws:SourceAccount':a},ArnEquals:{'aws:SourceArn':arn}}}]},
   Policies:[{PolicyName:'InvokePinnedAdaptiveHostsOnly',PolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['lambda:InvokeFunction'],
    Resource:[built.controllerFunctionArn,built.completionFunctionArn],Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}]}}]}};
 return {...addOnly(b,{AdaptiveControllerWorkflowRole:role,AdaptiveControllerWorkflow:{Type:'AWS::StepFunctions::StateMachine',...retain,
  Properties:{StateMachineName:'adaptive-rho-dev-adaptive-controller',StateMachineType:'STANDARD',RoleArn:get('AdaptiveControllerWorkflowRole'),Definition:built.definition,
   LoggingConfiguration:{Level:'OFF',IncludeExecutionData:false},TracingConfiguration:{Enabled:false},Tags:tags}},
  AdaptiveControllerWorkflowVersion:{Type:'AWS::StepFunctions::StateMachineVersion',...retain,Properties:{StateMachineArn:ref('AdaptiveControllerWorkflow'),StateMachineRevisionId:get('AdaptiveControllerWorkflow','StateMachineRevisionId')}}}),
  definitionHash:hash(built.definition),requiresObservedWorkflowVersion:true};
}
/** Exact qualified DescribeStateMachine plus the physical version ARN from
 * CloudFormation. Never append ':1' or infer a version from a mutable workflow. */
export function inspectAdaptiveControllerBinding(plan:AdaptiveControllerDeployment,physicalVersionArn:string,actual:any){
 const a=plan.profile.runtime.cluster.split(':')[4],built=adaptiveControllerDeploymentDefinition(plan),prefix=`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:`;
 assert(physicalVersionArn.startsWith(prefix));assert(/^[1-9][0-9]{0,8}$/.test(physicalVersionArn.slice(prefix.length)));
 assert.equal(actual.stateMachineArn,physicalVersionArn);assert.equal(actual.type,'STANDARD');assert.equal(actual.status,'ACTIVE');
 assert.equal(actual.roleArn,`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-controller-workflow`);
 const qualifiedDefinition=JSON.parse(actual.definition);assert.deepEqual(qualifiedDefinition,built.definition);assert.deepEqual(actual.loggingConfiguration,{level:'OFF',includeExecutionData:false});
 assert.deepEqual(actual.tracingConfiguration,{enabled:false});
 return {workflowArn:physicalVersionArn,workflowDefinitionHash:hash(qualifiedDefinition),launchAuthorized:false};
}
/** Pre-publication/deployment integrity, NOT financial or runtime approval.
 * Caller supplies the FULL bytes read at the reference's actual S3 version.
 * Never substitute a HEAD response or a receipt-shaped object for those bytes.
 * Full bindAdaptiveLaunchCapsule + verifyAdaptiveLaunchEvidence must still run
 * with the observed launch version and fresh evidence before activation/run. */
export function inspectAdaptiveLaunchBindingCapsule(plan:AdaptiveControllerDeployment,workflowArn:string,referenceRaw:string,capsuleRaw:string,hostImage:string=adaptiveHostReleasePin.platform,
 timingDecision?:AdaptiveTimingDecisionInputs,verifiedControllerWorkflowHash?:string){
 assert.equal(hostImage.length,71);assert.match(hostImage,/^sha256:[a-f0-9]{64}$/);
 const reference=parseAdaptiveLaunchReference(referenceRaw),a=plan.profile.runtime.cluster.split(':')[4],built=adaptiveControllerDeploymentDefinition(plan);
 const controllerWorkflowHash=verifiedControllerWorkflowHash??hash(built.definition);assert.match(controllerWorkflowHash,/^sha256:[a-f0-9]{64}$/);
 assert.equal(typeof capsuleRaw,'string');assert.equal(Buffer.byteLength(capsuleRaw),reference.bytes);assert.equal(contentHash(Buffer.from(capsuleRaw)),reference.sha256);
 assert.equal(reference.key,`adaptive-launch/${plan.profile.parentCampaign}/${reference.sha256.slice(7)}.json`);
 assert(new RegExp(`^arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:[1-9][0-9]{0,8}$`).test(workflowArn)&&!/[\r\n]/.test(workflowArn));
 const c=JSON.parse(capsuleRaw);assert.equal(JSON.stringify(c),capsuleRaw);
 assert.deepEqual(Object.keys(c).sort(),['envelope','financialEvidence','schemaVersion','serviceReview']);assert.equal(c.schemaVersion,'14B.adaptive-launch-capsule.2');
 for(const value of [c.envelope,c.financialEvidence,c.serviceReview])assert.equal(typeof value,'string');
 const e=JSON.parse(c.envelope),review=JSON.parse(c.serviceReview);assert.equal(JSON.stringify(e),c.envelope);assert.equal(JSON.stringify(review),c.serviceReview);
 assert.equal(e.schemaVersion,'14B.adaptive-launch-envelope.1');assert.equal(e.invokerArn,adaptiveLaunchSelf);assert.equal(review.invokerArn,adaptiveLaunchSelf);
 assert.deepEqual(e.profile,plan.profile);assert.equal(e.producerImageDigest,hostImage);
 assert.equal(e.controllerWorkflowArn,workflowArn);assert.equal(e.controllerWorkflowHash,controllerWorkflowHash);
 assert.equal(e.completionFunctionArn,plan.completionFunctionArn);assert.equal(e.completionTimeoutSeconds,plan.completionTimeoutSeconds);
 const s=e.specification;assert.equal(s.campaign,plan.profile.adaptiveCampaign);assert.deepEqual(s.runtime,plan.profile.runtime);assert.deepEqual(s.controller,plan.profile.controller);
 assert.deepEqual(s.gateway,plan.profile.gateway);assert.equal(s.watchdog.functionVersion,plan.profile.watchdog.functionVersion);assert.deepEqual(s.watchdog.existingCampaigns,[]);
 assert.equal(s.runtimeInventoryHash,plan.profile.runtimeInventoryHash);assert.equal(s.validatorSourceHash,plan.profile.validatorSourceHash);
 assert.equal(s.deadline,plan.deadline);assert.equal(s.maximumTicks,plan.maximumTicks);assert.deepEqual(s.scheduler,plan.scheduler);
 assert.equal(s.cost.evidenceHash,plan.costEvidenceHash);assert.equal(s.cost.maximumMicroUsd,plan.maximumMicroUsd);
 assert.equal(e.budget.deadline,plan.deadline);assert.equal(e.budget.evidenceHash,plan.costEvidenceHash);
 assert.equal(e.financial.evidenceHash,contentHash(Buffer.from(c.financialEvidence)));assert.equal(e.financial.serviceBoundsHash,contentHash(Buffer.from(c.serviceReview)));
 if(plan.profile.runtime.taskSeconds===120||timingDecision){assert(timingDecision,'120s local release requires explicit six-start decision');inspectApprovedAdaptiveLaunchTiming(e,timingDecision);}
 return {reference,workflowArn,capsuleHash:reference.sha256,integrityAndStaticBindingsVerified:true,financialEvidenceVerified:false,launchAuthorized:false};
}
/** Renew only the not-yet-materialized launch/service boundary. The deployed
 * controller workflow remains bound to the immutable historical plan. */
export function renewAdaptiveLaunchBindingPlanDeadline<T extends {deadline:number}>(historical:T,deadline:number):T{
 assert(Number.isSafeInteger(deadline)&&deadline>0,'invalid launch deadline');
 const renewed=structuredClone(historical);renewed.deadline=deadline;
 const comparable=structuredClone(renewed);comparable.deadline=historical.deadline;
 assert.deepEqual(comparable,historical,'launch plan changed outside deadline');return renewed;
}
/** Second dependent deployment. Reference must identify an already published,
 * verified capsule; creating a version still leaves Lambda disabled/logs-only.
 * Capsule publication, IAM cutover and activation are separate gated effects. */
export function patchAdaptiveLaunchBinding(b:any,pin:string,plan:AdaptiveControllerDeployment,snapshots:HostSnapshots,
 physicalVersionArn:string,actual:any,referenceRaw:string,capsuleRaw:string,hostImage:string=adaptiveHostReleasePin.platform,timingDecision?:AdaptiveTimingDecisionInputs,
 controllerPlan:AdaptiveControllerDeployment=plan,activeBaselineTemplateHash?:string,watchdogOverlay?:{version:string;imageDigest:string;historicalVersion:string}){
 const historical=structuredClone(controllerPlan),renewed=structuredClone(plan);historical.deadline=renewed.deadline;
 assert.deepEqual(historical,renewed,'controller/launch plans differ outside deadline');assert(controllerPlan.deadline<=plan.deadline,'launch deadline precedes controller deadline');
 baseline(b,pin,plan,snapshots,hostImage,activeBaselineTemplateHash,watchdogOverlay);const activeBaseline=activeBaselineTemplateHash!==undefined,
  observed=inspectAdaptiveControllerBinding(controllerPlan,physicalVersionArn,actual),
  {reference}=inspectAdaptiveLaunchBindingCapsule(plan,physicalVersionArn,referenceRaw,capsuleRaw,hostImage,timingDecision,observed.workflowDefinitionHash),
  inlineCapsule=encodeAdaptiveLaunchInlineCapsule(referenceRaw,capsuleRaw),
  p=plan.profile,a=p.runtime.cluster.split(':')[4],name='adaptive-rho-dev-adaptive-launch',tags=structuredClone(b.Resources.AdaptiveControllerRole.Properties.Tags);
 assert.equal(reference.key,`adaptive-launch/${p.parentCampaign}/${reference.sha256.slice(7)}.json`);
 assert.deepEqual(b.Resources.AdaptiveControllerWorkflow.Properties.Definition,adaptiveControllerDeploymentDefinition(controllerPlan).definition);
 assert(b.Resources.AdaptiveControllerWorkflowVersion);
 const logsOnlyRole={Type:'AWS::IAM::Role',Properties:{RoleName:name,Tags:tags,
  AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
  Policies:[{PolicyName:'AdaptiveConfiguredHostLogsOnly',PolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],
   Resource:`arn:aws:logs:us-east-1:${a}:log-group:/adaptive-rho/dev/adaptive-launch:log-stream:*`,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}]}}]}},
  resources={AdaptiveLaunchRole:activeBaseline?preserveActiveLaunchRole(b,logsOnlyRole):logsOnlyRole,
  AdaptiveLaunchLog:{Type:'AWS::Logs::LogGroup',...retain,Properties:{LogGroupName:'/adaptive-rho/dev/adaptive-launch',RetentionInDays:7,Tags:tags}},
  AdaptiveLaunchFunction:{Type:'AWS::Lambda::Function',...retain,Properties:{FunctionName:name,PackageType:'Image',Code:{ImageUri:`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hostImage}`},
   Architectures:['x86_64'],Role:get('AdaptiveLaunchRole'),ImageConfig:{EntryPoint:['/usr/local/bin/python3.12','-m','awslambdaric'],Command:['adaptive_rho.adaptive_host_ric.launch_handler'],WorkingDirectory:'/app'},
   MemorySize:512,Timeout:120,EphemeralStorage:{Size:512},ReservedConcurrentExecutions:activeBaseline?1:0,Environment:{Variables:{ADAPTIVE_RHO_LAUNCH_CAPSULE:inlineCapsule}},LoggingConfig:{LogGroup:ref('AdaptiveLaunchLog')},Tags:tags}},
  AdaptiveLaunchOperationalVersion:{Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref('AdaptiveLaunchFunction'),Description:`Bound launch host capsule ${reference.sha256}; disabled until separately approved operational cutover`}}};
 const existing=launchBindingIds.filter(id=>Object.hasOwn(b.Resources,id));
 if(existing.length===0)return {...addOnly(b,resources),controller:observed,requiresObservedLaunchVersion:true};
 assert.deepEqual(existing,[...launchBindingIds],'partial launch binding exists');
 assert.deepEqual(b.Resources.AdaptiveLaunchRole,resources.AdaptiveLaunchRole,'launch role drift');
 assert.deepEqual(b.Resources.AdaptiveLaunchLog,resources.AdaptiveLaunchLog,'launch log drift');
 const currentFunction=structuredClone(b.Resources.AdaptiveLaunchFunction),expectedFunction=structuredClone(resources.AdaptiveLaunchFunction),
  currentVariables=currentFunction.Properties?.Environment?.Variables;
 assert(currentVariables&&Object.keys(currentVariables).length===1,'installed launch binding shape');
 if(typeof currentVariables.ADAPTIVE_RHO_LAUNCH_CAPSULE==='string')parseAdaptiveLaunchInlineCapsule(currentVariables.ADAPTIVE_RHO_LAUNCH_CAPSULE);
 else parseAdaptiveLaunchReference(currentVariables.ADAPTIVE_RHO_LAUNCH_REFERENCE);
 assert.notDeepEqual(currentVariables,resources.AdaptiveLaunchFunction.Properties.Environment.Variables,'launch capsule already installed');
 expectedFunction.Properties.Environment.Variables=structuredClone(currentVariables);
 assert.deepEqual(currentFunction,expectedFunction,'launch function differs outside capsule reference');
 const currentVersion=b.Resources.AdaptiveLaunchOperationalVersion;
 assert.equal(currentVersion.Type,'AWS::Lambda::Version');assert.equal(currentVersion.DeletionPolicy,'Retain');assert.equal(currentVersion.UpdateReplacePolicy,'Retain');
 assert.deepEqual(currentVersion.Properties?.FunctionName,ref('AdaptiveLaunchFunction'));assert.match(currentVersion.Properties?.Description,/^Bound launch host(?: capsule sha256:[a-f0-9]{64})?; disabled until separately approved operational cutover$/);
 const next=structuredClone(b);next.Resources.AdaptiveLaunchFunction=resources.AdaptiveLaunchFunction;next.Resources.AdaptiveLaunchOperationalVersion=resources.AdaptiveLaunchOperationalVersion;
 return {template:next,added:[],modified:[...launchBindingRenewalIds],removed:[],launchAuthorized:false,activationAuthorized:false,
  controller:observed,requiresObservedLaunchVersion:true};
}
/** Both preview inventories must independently contain only the approved adds.
 * The full proposed template must also equal the locally derived target. A
 * dependency change is a scope decision, never silently ignored by count. */
export function reviewAdaptiveBindingAddOnly(standard:any,detailed:any,proposed:any,target:any,before:any,added:readonly string[]){
 assert(isDeepStrictEqual(proposed,target),'proposed binding template differs');assert([controllerBindingIds,launchBindingIds].some(ids=>isDeepStrictEqual(ids,added)));
 assert(standard.ChangeSetId&&standard.StackId,'missing binding change-set identity');assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
 const passive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].filter(id=>!added.includes(id)).sort();
 for(const cs of [standard,detailed]){
  assert.equal(cs.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');
  assert(!cs.NextToken,'unreviewed binding change-set page');assert(!cs.IncludeNestedStacks,'nested binding change set');const seen=new Set<string>(),observedPassive:string[]=[];
  for(const c of cs.Changes){const r=c.ResourceChange,id=r.LogicalResourceId;assert.equal(c.Type,'Resource');assert(!seen.has(id),'duplicate binding change-set resource');seen.add(id);
   assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length,'unreviewed binding resource metadata');
   if(added.includes(id)){assert.equal(r.Action,'Add');assert.equal(r.ResourceType,target.Resources[id].Type);assert(r.Replacement===undefined||r.Replacement==='False','binding addition replacement');continue;}
   assert(passive.includes(id),'unreviewed binding dependency');observedPassive.push(id);
   assert.deepEqual(target.Resources[id],before.Resources[id],'passive binding dependency changed workflow semantics');
   assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');
   assert.deepEqual(r.Scope,['Properties']);assert(!r.PolicyAction||r.PolicyAction==='Retain','unreviewed binding policy action');assert.equal(r.Details?.length,1);
   const d=r.Details[0],t=d.Target;assert.equal(t?.Attribute,'Properties');assert.equal(t.Name,'Definition');assert.equal(t.RequiresRecreation,'Never');
   if(t.Path!==undefined)assert.equal(t.Path,'/Properties/Definition');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');
   assert.equal(d.CausingEntity,undefined);
  }
  for(const id of added)assert(seen.has(id),'missing binding addition: '+id);
  assert(observedPassive.length===0||isDeepStrictEqual(observedPassive.sort(),passive),'partial passive binding dependencies');
 }
 return {reviewPassed:true,added:[...added],launchAuthorized:false};
}
/** Renewal is intentionally narrower than initial binding: the Lambda keeps
 * its identity and every property except the capsule reference, while one
 * retained immutable version is replaced. */
export function reviewAdaptiveLaunchBindingRenewal(standard:any,detailed:any,proposed:any,target:any,before:any,modified:readonly string[]){
 assert.deepEqual(modified,[...launchBindingRenewalIds]);assert(isDeepStrictEqual(proposed,target),'proposed binding renewal template differs');
 const untouched=structuredClone(before),expected=structuredClone(target);
 for(const id of launchBindingRenewalIds){delete untouched.Resources[id];delete expected.Resources[id];}
 assert.deepEqual(expected,untouched,'binding renewal changed an unrelated resource');
 assert.deepEqual(Object.keys(target.Resources.AdaptiveLaunchFunction.Properties.Environment.Variables),['ADAPTIVE_RHO_LAUNCH_CAPSULE']);
 parseAdaptiveLaunchInlineCapsule(target.Resources.AdaptiveLaunchFunction.Properties.Environment.Variables.ADAPTIVE_RHO_LAUNCH_CAPSULE);
 assert.equal(target.Resources.AdaptiveLaunchOperationalVersion.DeletionPolicy,'Retain');assert.equal(target.Resources.AdaptiveLaunchOperationalVersion.UpdateReplacePolicy,'Retain');
 const passive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].sort();
 for(const cs of [standard,detailed]){
  assert.equal(cs.StackName,'AdaptiveRhoPlatform-dev-ExecutionPlane');assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');
  assert.equal(cs.ChangeSetId,standard.ChangeSetId);assert.equal(cs.StackId,standard.StackId);assert(!cs.NextToken);assert(!cs.IncludeNestedStacks);
  const seen=new Set<string>(),observedPassive:string[]=[];
  for(const c of cs.Changes){const r=c.ResourceChange,id=r.LogicalResourceId;assert.equal(c.Type,'Resource');assert(!seen.has(id));seen.add(id);
   assert(!r.ChangeSetId&&!r.ModuleInfo&&!r.ResourceDriftIgnoredAttributes?.length);
   if(id==='AdaptiveLaunchFunction'||id==='AdaptiveLaunchOperationalVersion'){
    const version=id==='AdaptiveLaunchOperationalVersion';assert.equal(r.ResourceType,version?'AWS::Lambda::Version':'AWS::Lambda::Function');
    assert.equal(r.Action,'Modify');assert.equal(r.Replacement,version?'True':'False');assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details?.length,1);
    const d=r.Details[0],t=d.Target;assert.equal(t?.Attribute,'Properties');assert.equal(t.Name,version?'Description':'Environment');
    assert.equal(t.RequiresRecreation,version?'Always':'Never');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);continue;
   }
   assert(passive.includes(id),'unreviewed binding renewal dependency');observedPassive.push(id);
   assert.deepEqual(target.Resources[id],before.Resources[id],'passive binding dependency changed workflow semantics');
   assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details?.length,1);
   const d=r.Details[0],t=d.Target;assert.equal(t?.Attribute,'Properties');assert.equal(t.Name,'Definition');assert.equal(t.RequiresRecreation,'Never');
   if(t.Path!==undefined)assert.equal(t.Path,'/Properties/Definition');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);
  }
  for(const id of launchBindingRenewalIds)assert(seen.has(id),'missing binding renewal resource: '+id);
  assert(observedPassive.length===0||isDeepStrictEqual(observedPassive.sort(),passive),'partial passive binding renewal dependencies');
 }
 return {reviewPassed:true,modified:[...modified],launchAuthorized:false};
}
