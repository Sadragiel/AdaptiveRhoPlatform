import test from 'node:test';import assert from 'node:assert/strict';import jsonata from 'jsonata';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerDeploymentDefinition,type AdaptiveControllerDeployment} from '../lib/adaptive-controller-deployment.js';
import {adaptiveControllerCompletionWorkflow} from '../lib/adaptive-controller-completion-workflow.js';
import {adaptiveHostReleaseEnvironment} from '../lib/adaptive-host-release-template.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {patchAdaptiveControllerBinding,patchAdaptiveLaunchBinding,inspectAdaptiveControllerBinding,inspectAdaptiveLaunchBindingCapsule,renewAdaptiveLaunchBindingPlanDeadline,reviewAdaptiveBindingAddOnly,reviewAdaptiveLaunchBindingRenewal,controllerBindingIds,launchBindingIds,launchBindingRenewalIds} from '../lib/adaptive-operational-binding.js';
import {adaptiveLaunchDeploymentCapsule} from '../lib/adaptive-launch-capsule.js';
import {parseAdaptiveLaunchInlineCapsule} from '../lib/adaptive-launch-host.js';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),a='000000000000',
 dir=resolve(__dirname,'../../artifacts/step14b/adaptive-retained-host-release-20260917'),
 read=(n:string)=>JSON.parse(readFileSync(resolve(dir,n+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',a));
/** Recorded topology/version evidence, normalized inputs and regenerated hashes
 * solely for NONDEPLOYABLE local QA. No account value is recovered or guessed. */
function fixture(){
 const proof=read('verified'),b=read('template.redacted'),snapshots=read('configured-snapshots'),profile=proof.readback.profile;
 for(const role of ['controller','gateway','watchdog','completion'] as const){const stem='Adaptive'+role[0].toUpperCase()+role.slice(1),
  env={Variables:adaptiveHostReleaseEnvironment(role,adaptiveRegistryDeployment(profile),adaptiveHostReleasePin.platform)};
  b.Resources[stem+'Function'].Properties.Environment=structuredClone(env);snapshots[role].function.Configuration.Environment=structuredClone(env);}
 const plan:AdaptiveControllerDeployment={schemaVersion:'14B.adaptive-controller-deployment.1',profile,completionFunctionArn:proof.readback.completionFunctionArn,
  deadline:9007199254740991,maximumTicks:8,costEvidenceHash:hash('SYNTHETIC_TEST_RATES'),maximumMicroUsd:10000,
  scheduler:{intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:900},completionTimeoutSeconds:120};
 return{b,plan,snapshots};
}
function observation(plan:AdaptiveControllerDeployment){const arn=`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:37`;
 return{arn,actual:{stateMachineArn:arn,type:'STANDARD',status:'ACTIVE',roleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-controller-workflow`,
  definition:JSON.stringify(adaptiveControllerDeploymentDefinition(plan).definition),loggingConfiguration:{level:'OFF',includeExecutionData:false},tracingConfiguration:{enabled:false}}};}
const noChange=(before:any,after:any)=>{for(const[k,v]of Object.entries(before.Resources))assert.deepEqual(after.Resources[k],v,k);
 const left={...before},right={...after};delete left.Resources;delete right.Resources;assert.deepEqual(left,right);};
const launchBase=launchFixture();
async function capsule(plan:AdaptiveControllerDeployment,workflow:string,workflowPlan:AdaptiveControllerDeployment=plan){
 const {invokerArn,...e}=structuredClone((await launchBase).envelope);
 e.profile=structuredClone(plan.profile);e.producerImageDigest=adaptiveHostReleasePin.platform;e.controllerWorkflowArn=workflow;
 e.controllerWorkflowHash=hash(adaptiveControllerDeploymentDefinition(workflowPlan).definition);e.completionFunctionArn=plan.completionFunctionArn;e.completionTimeoutSeconds=plan.completionTimeoutSeconds;
 Object.assign(e.specification,{campaign:plan.profile.adaptiveCampaign,runtime:structuredClone(plan.profile.runtime),controller:structuredClone(plan.profile.controller),
  gateway:structuredClone(plan.profile.gateway),watchdog:{functionVersion:plan.profile.watchdog.functionVersion,existingCampaigns:[]},
  runtimeInventoryHash:plan.profile.runtimeInventoryHash,validatorSourceHash:plan.profile.validatorSourceHash,deadline:plan.deadline,maximumTicks:plan.maximumTicks,scheduler:plan.scheduler});
 e.specification.cost.evidenceHash=plan.costEvidenceHash;e.specification.cost.maximumMicroUsd=plan.maximumMicroUsd;
 e.budget.deadline=plan.deadline;e.budget.evidenceHash=plan.costEvidenceHash;
 // Deliberately NOT valid financial evidence: this gate must never claim it is.
 const financial=JSON.stringify({syntheticFinancialEvidence:true}),review=JSON.stringify({syntheticServiceReview:true});
 e.financial.evidenceHash=contentHash(Buffer.from(financial));e.financial.serviceBoundsHash=contentHash(Buffer.from(review));
 const raw=JSON.stringify(adaptiveLaunchDeploymentCapsule(e,financial,review));return {raw,reference:reference(raw,plan)};
}
function reference(raw:string,plan:AdaptiveControllerDeployment){const digest=contentHash(Buffer.from(raw));
 return JSON.stringify({key:`adaptive-launch/${plan.profile.parentCampaign}/${digest.slice(7)}.json`,version:'SYNTHETIC_VERSION',sha256:digest,bytes:Buffer.byteLength(raw)});}
test('deployment projection exactly matches existing runtime ASL across dynamic lineage and schedule variants',async()=>{
 const f=await controllerFixture();
 for(const ticks of [1,2,8,16])for(const seq of [0,1]){
  const t=fixture(),p=t.plan,c=structuredClone(f.scope);p.maximumTicks=ticks;p.profile.controller.functionVersion=seq?'17':'1';
  p.completionFunctionArn=p.completionFunctionArn.replace(/:[0-9]+$/,seq?':42':':1');
  c.runtime=p.profile.runtime;c.campaign=p.profile.adaptiveCampaign;c.functionVersion=p.profile.controller.functionVersion;
  c.functionArn=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-controller:${c.functionVersion}`;
  c.executionArn=`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-adaptive-controller:${p.profile.controller.executionName}`;
  c.deadline=p.deadline;c.maximumTicks=ticks;c.cost.evidenceHash=p.costEvidenceHash;c.cost.maximumMicroUsd=p.maximumMicroUsd;
  c.grantHash=hash({unavailableUntilUpstream:seq});c.initialSessionHash=hash({initialSession:seq});c.sourceBundleHash=hash({source:seq});c.configurationHash=hash({selectedCandidate:seq});
  const live=adaptiveControllerCompletionWorkflow(c,hash(c),p.scheduler,{functionArn:p.completionFunctionArn,parentCampaign:p.profile.parentCampaign,timeoutSeconds:p.completionTimeoutSeconds});
  assert.equal(JSON.stringify(adaptiveControllerDeploymentDefinition(p).definition),JSON.stringify(live.definition));
 }
});
test('static workflow rejects retry/redrive/foreign execution and expired clock using actual JSONata',async()=>{
 const p=fixture().plan,t=adaptiveControllerDeploymentDefinition(p).definition.States.Tick0,
  states:any={context:{Execution:{Id:`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-adaptive-controller:${p.profile.controller.executionName}`},State:{RetryCount:0}}},
  run=(raw:string,v:any)=>jsonata(raw.slice(2,-2)).evaluate({}, {states:v});
 assert.match(await run(t.Arguments.FunctionName,states),/:1$/);
 for(const change of [(x:any)=>x.context.Execution.Id+='other',(x:any)=>x.context.Execution.RedriveCount=1,(x:any)=>x.context.State.RetryCount=1]){
  const bad=structuredClone(states);change(bad);await assert.rejects(run(t.Arguments.FunctionName,bad));}
 const expired=adaptiveControllerDeploymentDefinition({...p,deadline:1}).definition.States.Tick0;await assert.rejects(run(expired.Arguments.FunctionName,states));
});
test('controller binding adds three resources only with exact version IAM and private execution data',()=>{
 const t=fixture(),r=patchAdaptiveControllerBinding(t.b,hash(t.b),t.plan,t.snapshots);noChange(t.b,r.template);assert.deepEqual(r.added,controllerBindingIds);
 assert.equal(Object.keys(r.template.Resources).length,133);assert.equal(r.launchAuthorized,false);assert.equal(r.activationAuthorized,false);
 const role=r.template.Resources.AdaptiveControllerWorkflowRole.Properties,policy=role.Policies[0].PolicyDocument;
 assert.equal(policy.Statement.length,1);assert.deepEqual(policy.Statement[0].Action,['lambda:InvokeFunction']);assert.equal(policy.Statement[0].Resource.length,2);
 assert(policy.Statement[0].Resource.every((v:string)=>/:[1-9][0-9]*$/.test(v)&&!v.includes('*')));
 assert.equal(role.AssumeRolePolicyDocument.Statement[0].Condition.StringEquals['aws:SourceAccount'],a);
 assert.equal(r.template.Resources.AdaptiveControllerWorkflow.Properties.LoggingConfiguration.IncludeExecutionData,false);
 assert.equal(r.template.Resources.AdaptiveControllerWorkflowVersion.UpdateReplacePolicy,'Retain');
});
test('observed qualified workflow version is used without guessing future Lambda/workflow versions',()=>{
 const t=fixture(),o=observation(t.plan),r=inspectAdaptiveControllerBinding(t.plan,o.arn,o.actual);assert.equal(r.workflowArn,o.arn);assert.equal(r.launchAuthorized,false);
 const reordered=structuredClone(o.actual),definition=JSON.parse(reordered.definition);
 reordered.definition=JSON.stringify(Object.fromEntries(Object.entries(definition).reverse()));
 const exact=inspectAdaptiveControllerBinding(t.plan,o.arn,reordered);
 assert.equal(exact.workflowDefinitionHash,hash(JSON.parse(reordered.definition)));assert.notEqual(exact.workflowDefinitionHash,r.workflowDefinitionHash);
 for(const edit of [(x:any)=>x.stateMachineArn=x.stateMachineArn.slice(0,-3),(x:any)=>x.type='EXPRESS',(x:any)=>x.loggingConfiguration.includeExecutionData=true,
  (x:any)=>x.roleArn+='other',(x:any)=>x.definition='{}']){const bad=structuredClone(o.actual);edit(bad);assert.throws(()=>inspectAdaptiveControllerBinding(t.plan,o.arn,bad));}
});
test('launch phase adds four disabled resources and does not grant start/funding or change parent/watchdog',async()=>{
 const t=fixture(),first=patchAdaptiveControllerBinding(t.b,hash(t.b),t.plan,t.snapshots),o=observation(t.plan),c=await capsule(t.plan,o.arn);
 const r=patchAdaptiveLaunchBinding(first.template,hash(first.template),t.plan,t.snapshots,o.arn,o.actual,c.reference,c.raw);noChange(first.template,r.template);assert.deepEqual(r.added,launchBindingIds);
 assert.equal(Object.keys(r.template.Resources).length,137);assert.equal(r.template.Resources.AdaptiveLaunchFunction.Properties.ReservedConcurrentExecutions,0);
 assert.deepEqual(r.template.Resources.AdaptiveLaunchRole.Properties.Policies[0].PolicyDocument.Statement[0].Action,['logs:CreateLogStream','logs:PutLogEvents']);
 assert.equal(parseAdaptiveLaunchInlineCapsule(r.template.Resources.AdaptiveLaunchFunction.Properties.Environment.Variables.ADAPTIVE_RHO_LAUNCH_CAPSULE).toString(),c.raw);
 assert.throws(()=>patchAdaptiveLaunchBinding(r.template,hash(r.template),t.plan,t.snapshots,o.arn,o.actual,c.reference,c.raw));
 assert.throws(()=>patchAdaptiveLaunchBinding(first.template,hash(first.template),t.plan,t.snapshots,o.arn,o.actual,c.reference.replace(t.plan.profile.parentCampaign,'v2-other'),c.raw));
});
test('launch binding preserves the exact historical controller workflow while renewing only the launch deadline',async()=>{
 const t=fixture(),controllerPlan={...structuredClone(t.plan),deadline:5000},launchPlan={...structuredClone(t.plan),deadline:5600},
  first=patchAdaptiveControllerBinding(t.b,hash(t.b),controllerPlan,t.snapshots),o=observation(controllerPlan),c=await capsule(launchPlan,o.arn,controllerPlan);
 const r=patchAdaptiveLaunchBinding(first.template,hash(first.template),launchPlan,t.snapshots,o.arn,o.actual,c.reference,c.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan);
 noChange(first.template,r.template);assert.deepEqual(r.added,launchBindingIds);
 const wrongWorkflow=structuredClone(o.actual);wrongWorkflow.definition=JSON.stringify(adaptiveControllerDeploymentDefinition(launchPlan).definition);
 assert.throws(()=>patchAdaptiveLaunchBinding(first.template,hash(first.template),launchPlan,t.snapshots,o.arn,wrongWorkflow,c.reference,c.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan));
 const changed=structuredClone(controllerPlan);changed.maximumTicks++;
 assert.throws(()=>patchAdaptiveLaunchBinding(first.template,hash(first.template),launchPlan,t.snapshots,o.arn,o.actual,c.reference,c.raw,
  adaptiveHostReleasePin.platform,undefined,changed),/differ outside deadline/);
 const shorter={...structuredClone(controllerPlan),deadline:controllerPlan.deadline-1},shortCapsule=await capsule(shorter,o.arn);
 assert.throws(()=>patchAdaptiveLaunchBinding(first.template,hash(first.template),shorter,t.snapshots,o.arn,o.actual,shortCapsule.reference,shortCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan),/precedes controller deadline/);
});
test('launch renewal changes only capsule reference and retained operational version',async()=>{
 const t=fixture(),controllerPlan={...structuredClone(t.plan),deadline:5000},firstPlan={...structuredClone(t.plan),deadline:5500},renewedPlan={...structuredClone(t.plan),deadline:5600},
  controller=patchAdaptiveControllerBinding(t.b,hash(t.b),controllerPlan,t.snapshots),o=observation(controllerPlan),firstCapsule=await capsule(firstPlan,o.arn,controllerPlan),
  installed=patchAdaptiveLaunchBinding(controller.template,hash(controller.template),firstPlan,t.snapshots,o.arn,o.actual,firstCapsule.reference,firstCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan),renewedCapsule=await capsule(renewedPlan,o.arn,controllerPlan),
  renewed=patchAdaptiveLaunchBinding(installed.template,hash(installed.template),renewedPlan,t.snapshots,o.arn,o.actual,renewedCapsule.reference,renewedCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan);
 assert.deepEqual(renewed.added,[]);assert.deepEqual(renewed.modified,launchBindingRenewalIds);assert.deepEqual(renewed.removed,[]);
 for(const [id,value] of Object.entries(installed.template.Resources))if(!launchBindingRenewalIds.includes(id as any))assert.deepEqual(renewed.template.Resources[id],value,id);
 const beforeFunction=structuredClone(installed.template.Resources.AdaptiveLaunchFunction),afterFunction=structuredClone(renewed.template.Resources.AdaptiveLaunchFunction);
 beforeFunction.Properties.Environment=afterFunction.Properties.Environment;assert.deepEqual(afterFunction,beforeFunction);
 assert.equal(parseAdaptiveLaunchInlineCapsule(afterFunction.Properties.Environment.Variables.ADAPTIVE_RHO_LAUNCH_CAPSULE).toString(),renewedCapsule.raw);
 assert.match(renewed.template.Resources.AdaptiveLaunchOperationalVersion.Properties.Description,new RegExp(renewedCapsule.reference?JSON.parse(renewedCapsule.reference).sha256:''));
 assert.throws(()=>patchAdaptiveLaunchBinding(installed.template,hash(installed.template),firstPlan,t.snapshots,o.arn,o.actual,firstCapsule.reference,firstCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan),/already installed/);
 const drift=structuredClone(installed.template);drift.Resources.AdaptiveLaunchRole.Properties.Policies[0].PolicyDocument.Statement[0].Action.push('lambda:InvokeFunction');
 assert.throws(()=>patchAdaptiveLaunchBinding(drift,hash(drift),renewedPlan,t.snapshots,o.arn,o.actual,renewedCapsule.reference,renewedCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan),/launch role drift/);
});

test('active launch renewal preserves activated host and launch concurrency',async()=>{
 const t=fixture(),controllerPlan={...structuredClone(t.plan),deadline:5000},firstPlan={...structuredClone(t.plan),deadline:5500},renewedPlan={...structuredClone(t.plan),deadline:5600},
  controller=patchAdaptiveControllerBinding(t.b,hash(t.b),controllerPlan,t.snapshots),o=observation(controllerPlan),firstCapsule=await capsule(firstPlan,o.arn,controllerPlan),
  installed=patchAdaptiveLaunchBinding(controller.template,hash(controller.template),firstPlan,t.snapshots,o.arn,o.actual,firstCapsule.reference,firstCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan),active=structuredClone(installed.template),snapshots=structuredClone(t.snapshots);
 for(const [role,value] of Object.entries({controller:1,gateway:2,watchdog:1,completion:1})){active.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.ReservedConcurrentExecutions=value;
  snapshots[role].concurrency.ReservedConcurrentExecutions=value;}
 active.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion=t.plan.profile.gateway.functionVersion;
 active.Resources.AdaptiveLaunchFunction.Properties.ReservedConcurrentExecutions=1;
 active.Resources.AdaptiveLaunchRole.Properties.Policies.push({PolicyName:'BoundedAdaptiveRuntime',PolicyDocument:{Version:'2012-10-17',Statement:[]}});
 active.Resources.AdaptiveWorkerRole.Properties.Policies=[{PolicyName:'BoundedAdaptiveRuntime',PolicyDocument:{Version:'2012-10-17',Statement:[]}}];
 const nextCapsule=await capsule(renewedPlan,o.arn,controllerPlan),renewed=patchAdaptiveLaunchBinding(active,hash(active),renewedPlan,snapshots,o.arn,o.actual,
  nextCapsule.reference,nextCapsule.raw,adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active));
 assert.deepEqual(renewed.template.Resources.AdaptiveLaunchRole,active.Resources.AdaptiveLaunchRole);
 assert.equal(renewed.template.Resources.AdaptiveLaunchFunction.Properties.ReservedConcurrentExecutions,1);
 for(const [role,value] of Object.entries({controller:1,gateway:2,watchdog:1,completion:1}))
  assert.equal(renewed.template.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.ReservedConcurrentExecutions,value);
 const bad=structuredClone(snapshots);bad.controller.concurrency.ReservedConcurrentExecutions=0;
 assert.throws(()=>patchAdaptiveLaunchBinding(active,hash(active),renewedPlan,bad,o.arn,o.actual,nextCapsule.reference,nextCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active)));
 const changedWorker=structuredClone(active);changedWorker.Resources.AdaptiveWorkerRole.Properties.Policies[0].PolicyName='Unexpected';
 assert.throws(()=>patchAdaptiveLaunchBinding(changedWorker,hash(changedWorker),renewedPlan,snapshots,o.arn,o.actual,nextCapsule.reference,nextCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active)),/completed activation template/);
 const changedLaunchRole=structuredClone(active);changedLaunchRole.Resources.AdaptiveLaunchRole.Properties.Policies[1].PolicyDocument.Statement.push({Effect:'Allow',Action:['iam:*'],Resource:'*'});
 assert.throws(()=>patchAdaptiveLaunchBinding(changedLaunchRole,hash(changedLaunchRole),renewedPlan,snapshots,o.arn,o.actual,nextCapsule.reference,nextCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active)),/completed activation template/);
});

test('active launch renewal materializes the exact post-activation watchdog overlay only',async()=>{
 const overlayImage='sha256:0787a6eb9034dc9e34d3a968c90090185d166c1e18854e69dec2be9a345aa5f2',overlayVersion='6',
  t=fixture(),controllerPlan={...structuredClone(t.plan),deadline:5000},firstPlan={...structuredClone(t.plan),deadline:5500},renewedPlan={...structuredClone(t.plan),deadline:5600},
  controller=patchAdaptiveControllerBinding(t.b,hash(t.b),controllerPlan,t.snapshots),o=observation(controllerPlan),firstCapsule=await capsule(firstPlan,o.arn,controllerPlan),
  installed=patchAdaptiveLaunchBinding(controller.template,hash(controller.template),firstPlan,t.snapshots,o.arn,o.actual,firstCapsule.reference,firstCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan),active=structuredClone(installed.template),snapshots=structuredClone(t.snapshots);
 for(const [role,value] of Object.entries({controller:1,gateway:2,watchdog:1,completion:1})){active.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.ReservedConcurrentExecutions=value;
  snapshots[role].concurrency.ReservedConcurrentExecutions=value;}
 active.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion=t.plan.profile.gateway.functionVersion;
 active.Resources.AdaptiveLaunchFunction.Properties.ReservedConcurrentExecutions=1;
 active.Resources.AdaptiveLaunchRole.Properties.Policies.push({PolicyName:'BoundedAdaptiveRuntime',PolicyDocument:{Version:'2012-10-17',Statement:[]}});
 active.Resources.AdaptiveWorkerRole.Properties.Policies=[{PolicyName:'BoundedAdaptiveRuntime',PolicyDocument:{Version:'2012-10-17',Statement:[]}}];
 active.Resources.AdaptiveWatchdogFunction.Properties.Code.ImageUri=`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${overlayImage}`;
 snapshots.watchdog.function.Code.ResolvedImageUri=active.Resources.AdaptiveWatchdogFunction.Properties.Code.ImageUri;
 snapshots.watchdog.function.Configuration.Version=overlayVersion;
 snapshots.watchdog.function.Configuration.FunctionArn=snapshots.watchdog.function.Configuration.FunctionArn.replace(/:[0-9]+$/,':'+overlayVersion);
 const overlay={version:overlayVersion,imageDigest:overlayImage,historicalVersion:t.plan.profile.watchdog.functionVersion},
  nextCapsule=await capsule(renewedPlan,o.arn,controllerPlan),renewed=patchAdaptiveLaunchBinding(active,hash(active),renewedPlan,snapshots,o.arn,o.actual,
   nextCapsule.reference,nextCapsule.raw,adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active),overlay);
 assert.equal(renewed.template.Resources.AdaptiveWatchdogFunction.Properties.Code.ImageUri,active.Resources.AdaptiveWatchdogFunction.Properties.Code.ImageUri);
 assert.equal(renewed.template.Resources.AdaptiveLaunchFunction.Properties.ReservedConcurrentExecutions,1);
 for(const mutate of [
  (x:any)=>x.snapshots.watchdog.function.Configuration.Version='7',
  (x:any)=>x.snapshots.watchdog.function.Code.ResolvedImageUri=x.snapshots.watchdog.function.Code.ResolvedImageUri.replace(overlayImage,hash('wrong')),
  (x:any)=>x.snapshots.watchdog.concurrency.ReservedConcurrentExecutions=0,
  (x:any)=>x.snapshots.watchdog.function.Configuration.Role+='-changed',
 ]){const candidate={snapshots:structuredClone(snapshots)};mutate(candidate);
  assert.throws(()=>patchAdaptiveLaunchBinding(active,hash(active),renewedPlan,candidate.snapshots,o.arn,o.actual,nextCapsule.reference,nextCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active),overlay));}
 assert.throws(()=>patchAdaptiveLaunchBinding(active,hash(active),renewedPlan,snapshots,o.arn,o.actual,nextCapsule.reference,nextCapsule.raw,
  adaptiveHostReleasePin.platform,undefined,controllerPlan,hash(active),{...overlay,imageDigest:hash('wrong')}));
});

test('capsule deployment checks full bytes and static bindings but NEVER blesses finances or a launch',async()=>{
 const t=fixture(),o=observation(t.plan),c=await capsule(t.plan,o.arn),r=inspectAdaptiveLaunchBindingCapsule(t.plan,o.arn,c.reference,c.raw);
 assert.equal(r.integrityAndStaticBindingsVerified,true);assert.equal(r.financialEvidenceVerified,false);assert.equal(r.launchAuthorized,false);
 for(const bad of [c.raw+' ',c.raw.slice(0,-1),'{}'])assert.throws(()=>inspectAdaptiveLaunchBindingCapsule(t.plan,o.arn,c.reference,bad));
 assert.throws(()=>inspectAdaptiveLaunchBindingCapsule(t.plan,o.arn,c.reference.replace('"bytes":','"bytes":1'),c.raw));
});
for(const kind of ['profile','workflow','workflowHash','completion','self','deadline','cost','scheduler','image','financialHash','reviewHash','watchdog'])test('capsule static binding rejects '+kind,async()=>{
 const t=fixture(),o=observation(t.plan),c=await capsule(t.plan,o.arn),value=JSON.parse(c.raw),e=JSON.parse(value.envelope);
 if(kind==='profile')e.profile.parentCampaign='v2-other';if(kind==='workflow')e.controllerWorkflowArn+='7';if(kind==='workflowHash')e.controllerWorkflowHash=hash('other');
 if(kind==='completion')e.completionFunctionArn+='7';if(kind==='self')e.invokerArn='guessed';if(kind==='deadline')e.specification.deadline--;
 if(kind==='cost')e.specification.cost.maximumMicroUsd++;if(kind==='scheduler')e.specification.scheduler.intervalSeconds++;
 if(kind==='image')e.producerImageDigest=hash('other');if(kind==='financialHash')value.financialEvidence='{}';if(kind==='reviewHash')value.serviceReview='{}';
 if(kind==='watchdog')e.specification.watchdog.existingCampaigns=['unreviewed'];
 value.envelope=JSON.stringify(e);const raw=JSON.stringify(value);
 assert.throws(()=>inspectAdaptiveLaunchBindingCapsule(t.plan,o.arn,reference(raw,t.plan),raw));
});
for(const kind of ['baselineHash','nonAws','hostVersion','hostImage','active','alias','retention','workerRights','lifetime','costHash','extra'])test('operational builder rejects '+kind,()=>{
 const t=fixture();let pin=hash(t.b);
 if(kind==='baselineHash')pin=hash('bad');if(kind==='nonAws')t.plan.profile.executionEnvironment='local-simulation';
 if(kind==='hostVersion')t.plan.profile.controller.functionVersion='99';if(kind==='hostImage')t.snapshots.controller.function.Code.ResolvedImageUri+='other';
 if(kind==='active')t.b.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions=1;
 if(kind==='alias')t.b.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion='2';if(kind==='retention')delete t.b.Resources.AdaptiveGatewayUrl.DeletionPolicy;
 if(kind==='workerRights')t.b.Resources.AdaptiveWorkerRole.Properties.Policies=[{PolicyName:'unreviewed'}];
 if(kind==='lifetime')t.plan.scheduler.workflowTimeoutSeconds=1;if(kind==='costHash')t.plan.costEvidenceHash='rates';if(kind==='extra')(t.plan as any).launch=true;
 if(['active','alias','retention','workerRights'].includes(kind))pin=hash(t.b);
 assert.throws(()=>patchAdaptiveControllerBinding(t.b,pin,t.plan,t.snapshots));
});
test('two-view add-only review rejects mismatch, missing, modification, changed template and pagination',()=>{
 const t=fixture(),r=patchAdaptiveControllerBinding(t.b,hash(t.b),t.plan,t.snapshots),view:any={ChangeSetId:'same',StackId:'stack',StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',
  Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:r.added.map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:r.template.Resources[id].Type,Action:'Add'}}))};
 assert.equal(reviewAdaptiveBindingAddOnly(view,view,r.template,r.template,t.b,controllerBindingIds).reviewPassed,true);
 for(const edit of [(v:any)=>v.ChangeSetId='other',(v:any)=>v.Changes.pop(),(v:any)=>v.Changes[0].ResourceChange.Action='Modify',(v:any)=>v.NextToken='next',
  (v:any)=>v.Changes[0].ResourceChange.Replacement='True',(v:any)=>v.Changes[1]=v.Changes[0]]){const bad=structuredClone(view);edit(bad);assert.throws(()=>reviewAdaptiveBindingAddOnly(view,bad,r.template,r.template,t.b,controllerBindingIds));}
 assert.throws(()=>reviewAdaptiveBindingAddOnly(view,view,{...r.template,Description:'unapproved'},r.template,t.b,controllerBindingIds));
});
test('launch renewal reviewer accepts only capsule Environment plus retained Version replacement',async()=>{
 const t=fixture(),controllerPlan={...structuredClone(t.plan),deadline:5000},firstPlan={...structuredClone(t.plan),deadline:5500},renewedPlan={...structuredClone(t.plan),deadline:5600},
  controller=patchAdaptiveControllerBinding(t.b,hash(t.b),controllerPlan,t.snapshots),o=observation(controllerPlan),firstCapsule=await capsule(firstPlan,o.arn,controllerPlan),
  installed=patchAdaptiveLaunchBinding(controller.template,hash(controller.template),firstPlan,t.snapshots,o.arn,o.actual,firstCapsule.reference,firstCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan),renewedCapsule=await capsule(renewedPlan,o.arn,controllerPlan),
  renewed=patchAdaptiveLaunchBinding(installed.template,hash(installed.template),renewedPlan,t.snapshots,o.arn,o.actual,renewedCapsule.reference,renewedCapsule.raw,
   adaptiveHostReleasePin.platform,undefined,controllerPlan);
 const row=(id:string,version:boolean)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:version?'AWS::Lambda::Version':'AWS::Lambda::Function',
  Action:'Modify',Replacement:version?'True':'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:version?'Description':'Environment',RequiresRecreation:version?'Always':'Never'},Evaluation:'Static',ChangeSource:'DirectModification'}]}}),
  view:any={ChangeSetId:'renew',StackId:'stack',StackName:'AdaptiveRhoPlatform-dev-ExecutionPlane',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
   Changes:[row('AdaptiveLaunchFunction',false),row('AdaptiveLaunchOperationalVersion',true)]};
 assert.equal(reviewAdaptiveLaunchBindingRenewal(view,view,renewed.template,renewed.template,installed.template,renewed.modified).reviewPassed,true);
 for(const mutate of [(v:any)=>v.Changes.pop(),(v:any)=>v.Changes[0].ResourceChange.Replacement='True',
  (v:any)=>v.Changes[1].ResourceChange.Details[0].Target.RequiresRecreation='Never',(v:any)=>v.Changes[0].ResourceChange.Details[0].Target.Name='Code',
  (v:any)=>v.Changes.push(row('Unknown',false))]){const bad=structuredClone(view);mutate(bad);
  assert.throws(()=>reviewAdaptiveLaunchBindingRenewal(view,bad,renewed.template,renewed.template,installed.template,renewed.modified));}
 const unrelated=structuredClone(renewed.template);unrelated.Resources.AdaptiveLaunchLog.Properties.RetentionInDays=30;
 assert.throws(()=>reviewAdaptiveLaunchBindingRenewal(view,view,unrelated,renewed.template,installed.template,renewed.modified));
});
test('launch plan deadline renewal changes only the service boundary',()=>{
 const historical=fixture().plan;historical.deadline=2500;const renewed=renewAdaptiveLaunchBindingPlanDeadline(historical,2800);
 assert.equal(renewed.deadline,2800);const comparable=structuredClone(renewed);comparable.deadline=historical.deadline;
 assert.deepEqual(comparable,historical);assert.deepEqual(renewAdaptiveLaunchBindingPlanDeadline(historical,2500),historical);
 assert.throws(()=>renewAdaptiveLaunchBindingPlanDeadline(historical,0));
});
