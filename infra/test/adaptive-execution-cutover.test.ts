import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';import {adaptiveHostReleaseEnvironment} from '../lib/adaptive-host-release-template.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {adaptiveControllerDeploymentDefinition} from '../lib/adaptive-controller-deployment.js';
import {patchAdaptiveControllerBinding,patchAdaptiveLaunchBinding} from '../lib/adaptive-operational-binding.js';
import {adaptiveLaunchSelf} from '../lib/adaptive-launch-capsule.js';import {patchAdaptiveExecutionCutover,renewAdaptiveExecutionCutoverPlanDeadline,type AdaptiveExecutionCutoverInput} from '../lib/adaptive-execution-cutover.js';
import {historicalExecutionCutoverControllerPlan} from '../scripts/support/adaptive-execution-cutover-phase-observer.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),a='000000000000',ref=(s:string)=>({Ref:s}),
 dir=resolve(__dirname,'../../artifacts/step14b/adaptive-retained-host-release-20260917'),read=(n:string)=>JSON.parse(readFileSync(resolve(dir,n+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',a));
function fixture(hostImage:string=adaptiveHostReleasePin.platform){
 const b=read('template.redacted'),proof=read('verified'),snapshots=read('configured-snapshots'),p=proof.readback.profile;
 for(const role of ['controller','gateway','watchdog','completion'] as const){const id='Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function',
  env={Variables:adaptiveHostReleaseEnvironment(role,adaptiveRegistryDeployment(p),hostImage)};
  b.Resources[id].Properties.Environment=env;snapshots[role].function.Configuration.Environment=structuredClone(env);
  b.Resources[id].Properties.Code.ImageUri=`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hostImage}`;
  snapshots[role].function.Code.ResolvedImageUri=b.Resources[id].Properties.Code.ImageUri;}
 const plan:AdaptiveExecutionCutoverInput['plan']={schemaVersion:'14B.adaptive-controller-deployment.1',profile:p,completionFunctionArn:proof.readback.completionFunctionArn,
  deadline:9007199254740991,maximumTicks:8,costEvidenceHash:hash('NOT_REAL_PRICES'),maximumMicroUsd:10000,scheduler:{intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:900},completionTimeoutSeconds:120},
  controllerPlan={...structuredClone(plan),deadline:plan.deadline-10},
  first=patchAdaptiveControllerBinding(b,hash(b),controllerPlan,snapshots,hostImage),controllerWorkflowArn=`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:37`,
  controllerWorkflow={stateMachineArn:controllerWorkflowArn,type:'STANDARD',status:'ACTIVE',roleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-controller-workflow`,definition:JSON.stringify(adaptiveControllerDeploymentDefinition(controllerPlan).definition),loggingConfiguration:{level:'OFF',includeExecutionData:false},tracingConfiguration:{enabled:false}},
  financialEvidence=JSON.stringify({NOT_VALID_FINANCIAL_EVIDENCE:true}),serviceReview=JSON.stringify({invokerArn:adaptiveLaunchSelf}),
  envelope={schemaVersion:'14B.adaptive-launch-envelope.1',invokerArn:adaptiveLaunchSelf,profile:p,producerImageDigest:hostImage,
   controllerWorkflowArn,controllerWorkflowHash:hash(JSON.parse(controllerWorkflow.definition)),completionFunctionArn:plan.completionFunctionArn,completionTimeoutSeconds:plan.completionTimeoutSeconds,
   specification:{campaign:p.adaptiveCampaign,runtime:p.runtime,controller:p.controller,gateway:p.gateway,watchdog:{functionVersion:p.watchdog.functionVersion,existingCampaigns:[]},
    runtimeInventoryHash:p.runtimeInventoryHash,validatorSourceHash:p.validatorSourceHash,deadline:plan.deadline,maximumTicks:plan.maximumTicks,scheduler:plan.scheduler,cost:{evidenceHash:plan.costEvidenceHash,maximumMicroUsd:plan.maximumMicroUsd}},
   budget:{deadline:plan.deadline,evidenceHash:plan.costEvidenceHash},financial:{evidenceHash:contentHash(Buffer.from(financialEvidence)),serviceBoundsHash:contentHash(Buffer.from(serviceReview))}},
  capsuleRaw=JSON.stringify({schemaVersion:'14B.adaptive-launch-capsule.2',envelope:JSON.stringify(envelope),financialEvidence,serviceReview}),sha256=contentHash(Buffer.from(capsuleRaw)),
  launchReference=JSON.stringify({key:`adaptive-launch/${p.parentCampaign}/${sha256.slice(7)}.json`,version:'SYNTHETIC_STATIC_ONLY',sha256,bytes:Buffer.byteLength(capsuleRaw)}),
  second=patchAdaptiveLaunchBinding(first.template,hash(first.template),plan,snapshots,controllerWorkflowArn,controllerWorkflow,launchReference,capsuleRaw,hostImage,undefined,controllerPlan),lp=second.template.Resources.AdaptiveLaunchFunction.Properties,
  launchFunction={Configuration:{FunctionName:lp.FunctionName,FunctionArn:`arn:aws:lambda:us-east-1:${a}:function:${lp.FunctionName}:49`,Version:'49',State:'Active',LastUpdateStatus:'Successful',
   Role:`arn:aws:iam::${a}:role/${lp.FunctionName}`,PackageType:'Image',MemorySize:512,Timeout:120,Architectures:['x86_64'],Environment:structuredClone(lp.Environment),ImageConfigResponse:{ImageConfig:structuredClone(lp.ImageConfig)}},Code:{ResolvedImageUri:lp.Code.ImageUri}},
  i:AdaptiveExecutionCutoverInput={plan,controllerPlan,snapshots,controllerWorkflowArn,controllerWorkflow,launchFunction,launchConcurrency:{ReservedConcurrentExecutions:0},launchReference,capsuleRaw,
   configurationHash:hash('SYNTHETIC_CONFIGURATION'),month:'2026-09',legacyWatchdogPolicyHash:hash(b.Resources.WatchdogRoleDefaultPolicy9C5B5B24.Properties.PolicyDocument)};
 return{b:second.template,i};
}

test('cutover preserves the historical controller deadline while the launch capsule uses the renewed service deadline',()=>{
 const f=fixture();assert(f.i.controllerPlan.deadline<f.i.plan.deadline);
 assert.doesNotThrow(()=>patchAdaptiveExecutionCutover(f.b,hash(f.b),f.i));
 for(const mutate of [(i:AdaptiveExecutionCutoverInput)=>i.controllerPlan={...structuredClone(i.plan)},
   (i:AdaptiveExecutionCutoverInput)=>i.controllerPlan.profile.parentCampaign+='-other',
   (i:AdaptiveExecutionCutoverInput)=>i.controllerPlan.completionFunctionArn+=':other',
   (i:AdaptiveExecutionCutoverInput)=>i.controllerPlan.deadline=i.plan.deadline+1]){
  const bad=fixture();mutate(bad.i);assert.throws(()=>patchAdaptiveExecutionCutover(bad.b,hash(bad.b),bad.i));
 }
});
test('continuation renews only the runtime cutover deadline and preserves the historical plan bytes',()=>{
 const f=fixture(),historical=structuredClone(f.i.controllerPlan),deadline=historical.deadline+5;
 const renewed=renewAdaptiveExecutionCutoverPlanDeadline(historical,deadline);
 assert.equal(renewed.deadline,deadline);assert.deepEqual(historical,f.i.controllerPlan);
 const comparable=structuredClone(renewed);comparable.deadline=historical.deadline;assert.deepEqual(comparable,historical);
 assert.throws(()=>renewAdaptiveExecutionCutoverPlanDeadline(historical,historical.deadline));
 assert.throws(()=>renewAdaptiveExecutionCutoverPlanDeadline(historical,historical.deadline-1));
 assert.throws(()=>renewAdaptiveExecutionCutoverPlanDeadline(historical,Number.NaN));
});
test('observer accepts only the exact durable controller-binding input and qualified host binding',()=>{
 const f=fixture(),hosts={profile:f.i.plan.profile,completionFunctionArn:f.i.plan.completionFunctionArn},prior:any={plan:f.i.controllerPlan,recipe:{phase:'controller-binding'}};
 assert.deepEqual(historicalExecutionCutoverControllerPlan(prior,hosts),f.i.controllerPlan);
 for(const mutate of [(p:any)=>p.recipe.phase='launch-binding',(p:any)=>p.plan.profile.parentCampaign+='-other',(p:any)=>p.plan.completionFunctionArn+=':other']){
  const bad=structuredClone(prior);mutate(bad);assert.throws(()=>historicalExecutionCutoverControllerPlan(bad,hosts));
 }
});

test('renewed explicit host digest propagates through controller, capsule, launch and cutover; mixed pair rejected',()=>{
 const image=hash('SYNTHETIC_RENEWED_HOST_MANIFEST'),f=fixture(image),r=patchAdaptiveExecutionCutover(f.b,hash(f.b),f.i,image);
 assert.match(r.template.Resources.AdaptiveLaunchFunction.Properties.Code.ImageUri,new RegExp(image+'$'));
 assert.throws(()=>patchAdaptiveExecutionCutover(f.b,hash(f.b),f.i));
 f.i.snapshots.gateway.function.Code.ResolvedImageUri=f.i.snapshots.gateway.function.Code.ResolvedImageUri.replace(image,adaptiveHostReleasePin.platform);
 assert.throws(()=>patchAdaptiveExecutionCutover(f.b,hash(f.b),f.i,image));
});
test('cutover preserves legacy cleanup, one schedule and alarms; scopes roles and has no launch/financial approval',()=>{
 const f=fixture(),r=patchAdaptiveExecutionCutover(f.b,hash(f.b),f.i),n=r.template.Resources,b=f.b.Resources;
 assert.deepEqual(r.added,['AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig']);assert.equal(r.modified.length,15);assert.deepEqual(r.removed,[]);
 for(const[id,value]of Object.entries(b))if(!r.modified.includes(id))assert.deepEqual(n[id],value,id);
 const old=b.WatchdogRoleDefaultPolicy9C5B5B24.Properties.PolicyDocument.Statement.filter((s:any)=>!s.Action.includes('logs:PutLogEvents')),
  next=n.AdaptiveWatchdogRole.Properties.Policies[1].PolicyDocument.Statement;
 assert.deepEqual(next.slice(0,old.length),old);assert(!next.some((s:any)=>s.Action.includes('ecs:RunTask')));
 assert.equal(n.Watchdog5D8A444B.Properties.ReservedConcurrentExecutions,0);
 for(const kind of ['Controller','Watchdog','Completion','Launch'])assert.equal(n['Adaptive'+kind+'Function'].Properties.ReservedConcurrentExecutions,1);
 assert.equal(n.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions,2);
 assert.equal(n.AdaptiveGatewayAlias.Properties.FunctionVersion,f.i.plan.profile.gateway.functionVersion);
 assert.deepEqual(n.WatchdogFailureAlarmA41970C0.Properties,{...b.WatchdogFailureAlarmA41970C0.Properties,Dimensions:[{Name:'FunctionName',Value:ref('AdaptiveWatchdogFunction')}]});
 assert.equal(n.WatchdogScheduleC50FCB48.Properties.Targets.length,1);assert.equal(n.WatchdogScheduleC50FCB48.Properties.Targets[0].Arn,r.watchdogArn);
 assert.equal(n.AdaptiveWatchdogSchedulePermission.Properties.FunctionName,r.watchdogArn);
 assert.equal(n.AdaptiveWatchdogSchedulePermission.Properties.SourceAccount,a);
 assert(!JSON.stringify(n.AdaptiveWatchdogSchedulePermission).includes('Fn::GetAtt')); // avoid rule/permission dependency cycle
 assert.deepEqual(n.AdaptiveWatchdogAsyncInvokeConfig,{Type:'AWS::Lambda::EventInvokeConfig',DependsOn:['AdaptiveWatchdogOperationalVersion'],Properties:{
  FunctionName:ref('AdaptiveWatchdogFunction'),Qualifier:{'Fn::GetAtt':['AdaptiveWatchdogOperationalVersion','Version']},MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60}});
 assert.equal(r.watchdogWillBeInvoked,true);assert.equal(r.deployable,false);assert.equal(r.financialEvidenceVerified,false);assert.equal(r.launchAuthorized,false);
 assert.throws(()=>patchAdaptiveExecutionCutover(r.template,hash(r.template),f.i));
});
for(const kind of ['baseline','legacyHash','legacyRights','oldActive','schedule','alarm','alias','retention','hostActive','hostDrift','foreignLaunch','launchImage','launchVersion','launchActive','workerRights','logsRights','workflow'])test('cutover rejects '+kind,()=>{
 const f=fixture();let pin=hash(f.b);
 if(kind==='baseline')pin=hash('wrong');if(kind==='legacyHash')f.i.legacyWatchdogPolicyHash=hash('wrong');
 if(kind==='legacyRights')f.b.Resources.WatchdogRoleDefaultPolicy9C5B5B24.Properties.PolicyDocument.Statement.pop();
 if(kind==='oldActive')f.b.Resources.Watchdog5D8A444B.Properties.ReservedConcurrentExecutions=0;
 if(kind==='schedule')f.b.Resources.WatchdogScheduleC50FCB48.Properties.Targets.push(f.b.Resources.WatchdogScheduleC50FCB48.Properties.Targets[0]);
 if(kind==='alarm')f.b.Resources.WatchdogFailureAlarmA41970C0.Properties.Dimensions=[];
 if(kind==='alias')f.b.Resources.AdaptiveGatewayAlias.Properties.FunctionVersion='42';if(kind==='retention')f.b.Resources.AdaptiveGatewayUrl.DeletionPolicy='Delete';
 if(kind==='hostActive')f.b.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions=2;
 if(kind==='hostDrift')f.i.snapshots.controller.function.Configuration.Timeout=1;
 if(kind==='foreignLaunch')f.i.launchFunction.Configuration.FunctionArn=f.i.launchFunction.Configuration.FunctionArn.replace(a,'111111111111');
 if(kind==='launchImage')f.i.launchFunction.Code.ResolvedImageUri+='other';if(kind==='launchVersion')f.i.launchFunction.Configuration.Version='50';
 if(kind==='launchActive')f.i.launchConcurrency.ReservedConcurrentExecutions=1;
 if(kind==='workerRights')f.b.Resources.AdaptiveWorkerRole.Properties.Policies=[{PolicyName:'unexpected'}];
 if(kind==='logsRights')f.b.Resources.AdaptiveGatewayRole.Properties.Policies[0].PolicyDocument.Statement[0].Action.push('ecs:RunTask');
 if(kind==='workflow')f.i.controllerWorkflow.definition='{}';if(kind!=='baseline')pin=hash(f.b);
 assert.throws(()=>patchAdaptiveExecutionCutover(f.b,pin,f.i));
});
