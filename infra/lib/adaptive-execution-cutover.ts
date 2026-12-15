/** Local operational cutover composer. No SDK or implicit launch authority.
 * Produces an activation proposal, not a deployable approval. In particular the
 * schedule WILL invoke the new watchdog once deployed: never call this a
 * "no Lambda invocations" group. Fresh idle/financial/rights checks remain. */
import assert from 'node:assert/strict';import {contentHash} from './cloud-worker-contract.js';
import {adaptiveOperationalIam} from './adaptive-operational-iam.js';
import {inspectAdaptiveConfiguredHosts,adaptiveReleaseHosts} from './adaptive-host-release-template.js';
import {inspectAdaptiveControllerBinding,inspectAdaptiveLaunchBindingCapsule,type HostSnapshots} from './adaptive-operational-binding.js';
import {adaptiveRegistryDeployment} from './adaptive-registered-hosts.js';
import {adaptiveHostReleasePin} from './adaptive-host-release.js';
import type {AdaptiveTimingDecisionInputs} from './adaptive-approved-timing.js';
import type {AdaptiveControllerDeployment} from './adaptive-controller-deployment.js';
import {encodeAdaptiveLaunchInlineCapsule} from './adaptive-launch-host.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),ref=(s:string)=>({Ref:s}),title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export interface AdaptiveExecutionCutoverInput {
 plan:AdaptiveControllerDeployment;controllerPlan:AdaptiveControllerDeployment;snapshots:HostSnapshots;controllerWorkflowArn:string;controllerWorkflow:any;
 launchFunction:any;launchConcurrency:any;launchReference:string;capsuleRaw:string;
 configurationHash:string;month:string;legacyWatchdogPolicyHash:string;
}
/** Renew only the not-yet-materialized cutover service boundary. The deployed
 * controller plan remains a separate immutable predecessor and is never
 * rewritten by this helper. */
export function renewAdaptiveExecutionCutoverPlanDeadline<T extends {deadline:number}>(plan:T,deadline:number):T{
 assert(Number.isSafeInteger(deadline)&&deadline>plan.deadline,'cutover deadline must strictly renew the historical deadline');
 const renewed=structuredClone(plan);renewed.deadline=deadline;
 const comparable=structuredClone(renewed);comparable.deadline=plan.deadline;assert.deepEqual(comparable,plan);
 return renewed;
}
export function patchAdaptiveExecutionCutover(b:any,pin:string,i:AdaptiveExecutionCutoverInput,hostImage:string=adaptiveHostReleasePin.platform,timingDecision?:AdaptiveTimingDecisionInputs){
 assert.equal(hash(b),pin);assert.deepEqual(Object.keys(i).sort(),['capsuleRaw','configurationHash','controllerPlan','controllerWorkflow','controllerWorkflowArn','launchConcurrency','launchFunction','launchReference','legacyWatchdogPolicyHash','month','plan','snapshots']);
 const historical=structuredClone(i.controllerPlan),renewed=structuredClone(i.plan),historicalAtRenewedDeadline=structuredClone(historical);
 historicalAtRenewedDeadline.deadline=renewed.deadline;assert.deepEqual(historicalAtRenewedDeadline,renewed,'controller/cutover plans differ outside deadline');
 assert(historical.deadline<=renewed.deadline,'cutover deadline precedes controller deadline');
 const p=i.plan.profile,a=p.runtime.cluster.split(':')[4],observed=inspectAdaptiveConfiguredHosts(adaptiveRegistryDeployment(p),hostImage,i.snapshots);
 assert.deepEqual(observed.profile,p);assert.equal(observed.completionFunctionArn,i.plan.completionFunctionArn);
 const controller=inspectAdaptiveControllerBinding(i.controllerPlan,i.controllerWorkflowArn,i.controllerWorkflow);
 inspectAdaptiveLaunchBindingCapsule(i.plan,i.controllerWorkflowArn,i.launchReference,i.capsuleRaw,hostImage,timingDecision,controller.workflowDefinitionHash);
 assert.deepEqual(b.Resources.AdaptiveControllerWorkflow.Properties.Definition,JSON.parse(i.controllerWorkflow.definition));
 const lc=i.launchFunction?.Configuration,lp=b.Resources.AdaptiveLaunchFunction?.Properties;
 assert(lc&&lp);assert.equal(lp.ReservedConcurrentExecutions,0);assert.equal(i.launchConcurrency.ReservedConcurrentExecutions,0);
 assert.equal(lc.FunctionName,'adaptive-rho-dev-adaptive-launch');assert(/^[1-9][0-9]{0,8}$/.test(lc.Version)&&!/[\r\n]/.test(lc.Version));
 const launchArn=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-launch:${lc.Version}`;
 assert.equal(lc.FunctionArn,launchArn);assert.equal(lc.State,'Active');assert.equal(lc.LastUpdateStatus,'Successful');
 assert.equal(lc.Role,`arn:aws:iam::${a}:role/adaptive-rho-dev-adaptive-launch`);assert.equal(lc.PackageType,'Image');
 assert.equal(lc.MemorySize,512);assert.equal(lc.Timeout,120);assert.deepEqual(lc.Architectures,['x86_64']);
 assert.deepEqual(lp.Environment,{Variables:{ADAPTIVE_RHO_LAUNCH_CAPSULE:encodeAdaptiveLaunchInlineCapsule(i.launchReference,i.capsuleRaw)}});assert.deepEqual(lc.Environment,lp.Environment);
 assert.deepEqual(lp.Code,{ImageUri:`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hostImage}`});
 assert.equal(i.launchFunction.Code.ResolvedImageUri,lp.Code.ImageUri);assert.deepEqual(lc.ImageConfigResponse?.ImageConfig,lp.ImageConfig);assert(!lc.ImageConfigResponse?.Error);
 for(const kind of adaptiveReleaseHosts){const prop=b.Resources['Adaptive'+title(kind)+'Function'].Properties,s=i.snapshots[kind];
  assert.equal(prop.ReservedConcurrentExecutions,0);assert.deepEqual(prop.Environment,s.function.Configuration.Environment);assert.deepEqual(prop.Code,{ImageUri:s.function.Code.ResolvedImageUri});}
 const n=structuredClone(b),r=n.Resources,oldId='Watchdog5D8A444B',ruleId='WatchdogScheduleC50FCB48',alarmId='WatchdogFailureAlarmA41970C0',oldPolicyId='WatchdogRoleDefaultPolicy9C5B5B24',
  policySource=r[oldPolicyId],oldPolicy=policySource?.Properties?.PolicyDocument;
 assert.equal(policySource.Type,'AWS::IAM::Policy');assert.deepEqual(policySource.Properties.Roles,[ref('WatchdogRole03EFD797')]);
 assert.equal(hash(oldPolicy),i.legacyWatchdogPolicyHash,'legacy cleanup rights were not separately reviewed');
 assert.equal(oldPolicy.Version,'2012-10-17');assert.equal(oldPolicy.Statement.length,5);
 const oldLogs=oldPolicy.Statement.filter((s:any)=>s.Action?.includes('logs:PutLogEvents'));assert.equal(oldLogs.length,1);
 assert.deepEqual(oldLogs[0].Action,['logs:CreateLogStream','logs:PutLogEvents']);
 const cleanup=oldPolicy.Statement.filter((s:any)=>s!==oldLogs[0]);assert(cleanup.some((s:any)=>s.Action.includes('dynamodb:Scan')));
 assert(cleanup.some((s:any)=>s.Action.includes('ecs:StopTask')));assert(!cleanup.some((s:any)=>s.Action.includes('ecs:RunTask')));
 assert.equal(r[oldId].Properties.FunctionName,'adaptive-rho-dev-execution-watchdog');assert.equal(r[oldId].Properties.ReservedConcurrentExecutions,1);
 const rule=r[ruleId].Properties,alarm=r[alarmId].Properties;
 assert.equal(rule.Name,'adaptive-rho-dev-execution-watchdog-tick');assert.equal(rule.ScheduleExpression,'rate(1 minute)');assert.equal(rule.State,'ENABLED');
 assert.deepEqual(rule.Targets,[{Arn:{'Fn::GetAtt':[oldId,'Arn']},Id:'Target0',RetryPolicy:{MaximumRetryAttempts:0}}]);
 assert.equal(alarm.MetricName,'Errors');assert.equal(alarm.Namespace,'AWS/Lambda');assert.deepEqual(alarm.Dimensions,[{Name:'FunctionName',Value:ref(oldId)}]);
 assert.deepEqual(r.AdaptiveGatewayAlias.Properties,{Name:'worker-ingress',FunctionName:ref('AdaptiveGatewayFunction'),FunctionVersion:{'Fn::GetAtt':['AdaptiveGatewayFoundationVersion','Version']}});
 for(const id of ['AdaptiveGatewayUrl','AdaptiveWorkerTask']){assert.equal(r[id].DeletionPolicy,'Retain');assert.equal(r[id].UpdateReplacePolicy,'Retain');}
 const docs=adaptiveOperationalIam({profile:p,configurationHash:i.configurationHash,month:i.month,controllerWorkflowArn:i.controllerWorkflowArn,launchReference:i.launchReference});
 const attach=(kind:string,document:any)=>{const role=r['Adaptive'+title(kind)+'Role'];assert.equal(role.Type,'AWS::IAM::Role');
  assert.equal(role.Properties.RoleName,'adaptive-rho-dev-adaptive-'+kind);assert(!role.Properties.ManagedPolicyArns?.length);
  const old=role.Properties.Policies??[];assert(kind==='worker'?old.length===0:old.length===1);
  if(kind!=='worker'){assert.equal(old[0].PolicyName,kind==='gateway'?'AdaptiveFoundationOnly':'AdaptiveConfiguredHostLogsOnly');assert(old[0].PolicyDocument.Statement.every((s:any)=>s.Action.every((x:string)=>['logs:CreateLogStream','logs:PutLogEvents'].includes(x))));}
  role.Properties.Policies=[...old,{PolicyName:'BoundedAdaptiveRuntime',PolicyDocument:document}];
  assert(role.Properties.Policies.reduce((n:number,x:any)=>n+JSON.stringify(x.PolicyDocument).length,0)<=10240,'aggregate inline role policy size');};
 for(const kind of ['controller','gateway','completion','launch','worker'] as const)attach(kind,docs[kind]);
 attach('watchdog',{Version:'2012-10-17',Statement:[...structuredClone(cleanup),...docs.watchdogAdditional.Statement]});
 for(const kind of [...adaptiveReleaseHosts,'launch'])r['Adaptive'+title(kind)+'Function'].Properties.ReservedConcurrentExecutions=kind==='gateway'?2:1;
 r[oldId].Properties.ReservedConcurrentExecutions=0;
 r.AdaptiveGatewayAlias.Properties.FunctionVersion=p.gateway.functionVersion;
 const watchdogArn=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-watchdog:${p.watchdog.functionVersion}`,permissionId='AdaptiveWatchdogSchedulePermission',asyncConfigId='AdaptiveWatchdogAsyncInvokeConfig';
 assert(!r[permissionId]);r[permissionId]={Type:'AWS::Lambda::Permission',DependsOn:['AdaptiveWatchdogFunction'],Properties:{Action:'lambda:InvokeFunction',Principal:'events.amazonaws.com',
  FunctionName:watchdogArn,SourceAccount:a,SourceArn:`arn:aws:events:us-east-1:${a}:rule/${rule.Name}`}};
 assert(!r[asyncConfigId]);r[asyncConfigId]={Type:'AWS::Lambda::EventInvokeConfig',DependsOn:['AdaptiveWatchdogOperationalVersion'],Properties:{
  FunctionName:ref('AdaptiveWatchdogFunction'),Qualifier:{'Fn::GetAtt':['AdaptiveWatchdogOperationalVersion','Version']},MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60}};
 rule.Targets=[{Arn:watchdogArn,Id:'Target0',Input:JSON.stringify({schemaVersion:'14B.adaptive-watchdog-request.1'}),RetryPolicy:{MaximumRetryAttempts:0}}];
 r[ruleId].DependsOn=[...new Set([...(r[ruleId].DependsOn??[]),permissionId,'AdaptiveWatchdogRole','AdaptiveWatchdogFunction'])];
 alarm.Dimensions=[{Name:'FunctionName',Value:ref('AdaptiveWatchdogFunction')}];
 const modified=Object.keys(b.Resources).filter(id=>hash(b.Resources[id])!==hash(r[id]));
 assert.deepEqual(modified.slice().sort(),[...['controller','gateway','watchdog','completion','launch','worker'].map(k=>'Adaptive'+title(k)+'Role'),
  ...[...adaptiveReleaseHosts,'launch'].map(k=>'Adaptive'+title(k)+'Function'),oldId,ruleId,alarmId,'AdaptiveGatewayAlias'].sort());
 return{template:n,added:[permissionId,asyncConfigId],modified,removed:[],launchArn,watchdogArn,legacyCleanupPreserved:true,
  oneWatchdogSchedule:true,watchdogWillBeInvoked:true,financialEvidenceVerified:false,deployable:false,launchAuthorized:false,
  requiredGates:['fresh idle and pending-reservation inspection','complete upstream and parent cutover readback','scoped IAM and both change-set views',
   'new approval including scheduled watchdog invocations','fresh full combined cost <= approved cap','separate single-run funding/start approval']};
}
