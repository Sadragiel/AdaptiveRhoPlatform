/** Execution cutover behind the durable transaction. Importing this file never
 * calls AWS. The scheduled watchdog is an explicit activation effect. Real
 * financial/quiescence/permission gates have NO permissive default. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {patchAdaptiveExecutionCutover,type AdaptiveExecutionCutoverInput} from '../../lib/adaptive-execution-cutover.js';
import {executionCutoverEffects,reviewAdaptiveCutoverRelease} from '../../lib/adaptive-cutover-release-review.js';
import type {AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import {parseAdaptiveLaunchReference} from '../../lib/adaptive-launch-host.js';
import {upstreamFunctionProof,upstreamWorkflowProof} from './scientific-upstream-release-ports.js';
import {sameScientificTaskRevision} from './scientific-upstream-iam-release-ports.js';
import {inspectReleaseIamDocuments,decodeReleasePolicy,resolveReleaseIamValue} from './adaptive-release-iam-readback.js';
import {createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseCfnDependencies,type ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
const oldFunction='Watchdog5D8A444B',ruleId='WatchdogScheduleC50FCB48',alarmId='WatchdogFailureAlarmA41970C0',workerId='AdaptiveWorkerTask';
const roles=['Controller','Gateway','Watchdog','Completion','Launch','Worker'].map(k=>'Adaptive'+k+'Role');
export const executionCutoverFunctionIds=[...['Controller','Gateway','Watchdog','Completion','Launch'].map(k=>'Adaptive'+k+'Function'),oldFunction,
  ...['Validator','Finalizer','Controller','Observer','Dispatcher'].map(k=>'ScientificV2'+k+'Function')];
export interface ExecutionCutoverReleaseInput {
  account:string;before:any;other:any;beforeInventory:ReleaseInventory;otherInventory:ReleaseInventory;
  cutover:AdaptiveExecutionCutoverInput;hostImage:string;timingDecision?:AdaptiveTimingDecisionInputs;
  retained:Record<string,any>;latest:Record<string,any>;worker:any;
}
export interface CutoverReadiness {
  at:number;inputHash:string;financialEvidenceHash:string;quiescenceEvidenceHash:string;approvalEvidenceHash:string;
  scheduledWatchdogInvocationsApproved:true;
}
export type ExecutionCutoverDependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>&{
  /** Must inspect full current finance, pending reservations and explicit
   * scheduled invocation approval. A simulator supplies synthetic evidence. */
  readiness(input:ExecutionCutoverReleaseInput,stage:'before'|'after',call:ReleaseAwsCall):Promise<CutoverReadiness>;
  historicalInputCompatibility?:{historicalInputHash:string;normalizedInputHash:string};
};
const latestProof=(v:any)=>{const n=upstreamFunctionProof(v);for(const k of ['RevisionId','LastModified'])delete n.Configuration[k];return n;};
export function retainedExecutionLambdaProof(id:string,value:any){
  const state=value?.Configuration?.State;
  assert(state==='Active'||state==='Inactive','retained Lambda version is neither active nor idle');
  if(state==='Inactive'){
    assert(!id.includes('RuntimeVersion'),'runtime Lambda version must remain active');
    assert.notEqual(id,'AdaptiveLaunchOperationalVersion','new launch operational version must remain active');
    assert.equal(value.Configuration.StateReasonCode,'Idle','inactive retained Lambda version is not idle');
    assert.equal(value.Configuration.StateReason,'The function is currently idle.','unexpected inactive retained Lambda reason');
  }
  return upstreamFunctionProof(value);
}
/** Lambda exposes LastModified and RevisionId as function-level operational
 * metadata even when a version-qualified immutable payload is read. They are
 * excluded symmetrically; every identity, code and configuration field stays
 * in the retained-version proof. */
export function retainedExecutionLambdaSemanticProof(id:string,value:any){
  const proof=retainedExecutionLambdaProof(id,value);
  for(const key of ['RevisionId','LastModified'])delete proof.Configuration[key];
  return proof;
}
export function composeAdaptiveExecutionCutoverRelease(raw:ExecutionCutoverReleaseInput){
  const input=structuredClone(raw),b=input.before,i=input.cutover,inventory=input.beforeInventory;
  assert.match(input.account,/^\d{12}$/);assert.equal(input.account.length,12);assert.equal(i.plan.profile.runtime.cluster.split(':')[4],input.account);
  const projection=patchAdaptiveExecutionCutover(b,releaseHash(b),i,input.hostImage,input.timingDecision),effects=executionCutoverEffects(b,projection);
  const retainedIds=Object.keys(b.Resources).filter(id=>id.startsWith('Adaptive')&&['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(b.Resources[id].Type)).sort();
  assert.deepEqual(Object.keys(input.retained).sort(),retainedIds);assert.deepEqual(Object.keys(input.latest).sort(),executionCutoverFunctionIds.slice().sort());
  for(const id of retainedIds){const v=input.retained[id];assert.equal(v.Configuration?.FunctionArn??v.stateMachineArn,inventory[id]?.physicalId);
    if(b.Resources[id].Type==='AWS::Lambda::Version')input.retained[id]=retainedExecutionLambdaSemanticProof(id,v);
    else assert.equal(v.status,'ACTIVE');}
  const byArn=(arn:string)=>{const id=retainedIds.find(k=>inventory[k].physicalId===arn);assert(id,'missing observed predecessor');return id;};
  for(const s of Object.values(i.snapshots)){const id=byArn(s.function.Configuration.FunctionArn);
    assert.deepEqual(retainedExecutionLambdaSemanticProof(id,s.function),input.retained[id]);}
  {const id=byArn(i.launchFunction.Configuration.FunctionArn);assert.deepEqual(retainedExecutionLambdaSemanticProof(id,i.launchFunction),input.retained[id]);}
  {const id=byArn(i.controllerWorkflowArn);assert.deepEqual(upstreamWorkflowProof(i.controllerWorkflow),upstreamWorkflowProof(input.retained[id]));}
  for(const id of executionCutoverFunctionIds){const v=input.latest[id],p=b.Resources[id].Properties,c=v.Configuration;
    assert.equal(c.FunctionArn,`arn:aws:lambda:us-east-1:${input.account}:function:${p.FunctionName}`);assert.equal(c.Version,'$LATEST');
    assert.equal(c.State,'Active');assert.equal(c.LastUpdateStatus,'Successful');assert.equal(c.FunctionName,inventory[id].physicalId);assert.equal(c.FunctionName,p.FunctionName);
    assert.deepEqual(c.Environment,resolveReleaseIamValue(p.Environment??{},b,inventory,input.account));assert.equal(c.Timeout,p.Timeout);assert.equal(c.MemorySize,p.MemorySize??128);
    assert.equal(c.Role,resolveReleaseIamValue(p.Role,b,inventory,input.account));
    if(p.PackageType==='Image'){assert.equal(v.Code.ResolvedImageUri,p.Code.ImageUri);assert(!c.ImageConfigResponse?.Error);
      assert.deepEqual(c.ImageConfigResponse?.ImageConfig??{},p.ImageConfig??{});}
    input.latest[id]=latestProof(v);}
  const t=input.worker.taskDefinition,p=b.Resources[workerId].Properties;
  assert.equal(t.taskDefinitionArn,inventory[workerId].physicalId);assert.equal(t.taskDefinitionArn,i.plan.profile.runtime.taskDefinition);assert.equal(t.status,'ACTIVE');
  assert.equal(t.family,p.Family);assert.equal(String(t.cpu),p.Cpu);assert.equal(String(t.memory),p.Memory);assert.equal(t.networkMode,p.NetworkMode);
  assert.equal(t.taskRoleArn,i.plan.profile.runtime.taskRole);assert.equal(t.executionRoleArn,i.plan.profile.runtime.executionRole);
  assert.equal(t.containerDefinitions.length,1);assert.equal(t.containerDefinitions[0].image,p.ContainerDefinitions[0].Image);
  assert.equal(t.containerDefinitions[0].image,`${input.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${i.plan.profile.runtime.imageDigest}`);
  assert(t.containerDefinitions[0].environment.some((v:any)=>v.name==='ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL'&&v.value===`https://${i.plan.profile.gateway.urlDomain}/`));
  return {input,projection,effects,retainedIds,inputHash:releaseHash(input),templateHash:releaseHash(projection.template),baselineHash:releaseHash(b),reviewedEffectsHash:releaseHash(effects)};
}
export function verifyExecutionCutoverHistoricalInputCompatibility(plan:ReleaseTransactionPlan,raw:ExecutionCutoverReleaseInput,
  normalized:ReturnType<typeof composeAdaptiveExecutionCutoverRelease>,binding:{historicalInputHash:string;normalizedInputHash:string}){
  assert.equal(plan.phase,'execution-cutover');assert.equal(plan.inputHash,binding.historicalInputHash,'historical plan/input binding changed');
  assert.equal(releaseHash(raw),binding.historicalInputHash,'historical execution-cutover input bytes changed');
  assert.equal(normalized.inputHash,binding.normalizedInputHash,'normalized execution-cutover input changed');
  assert.notEqual(binding.historicalInputHash,binding.normalizedInputHash,'historical compatibility must not weaken a current input');
  const expected=structuredClone(normalized.input);
  const restoreVolatile=(source:any,target:any,label:string)=>{
    assert(source&&target,`missing retained Lambda proof: ${label}`);
    for(const key of ['LastModified','RevisionId']){assert.equal(typeof source[key],'string',`missing historical ${key}: ${label}`);assert(!Object.prototype.hasOwnProperty.call(target,key));target[key]=source[key];}
  };
  for(const id of normalized.retainedIds){
    if(raw.before.Resources[id].Type!=='AWS::Lambda::Version')continue;
    restoreVolatile(raw.retained[id]?.Configuration,expected.retained[id]?.Configuration,`retained.${id}`);
  }
  const rawSnapshots=raw.cutover.snapshots as Record<string,any>,expectedSnapshots=expected.cutover.snapshots as Record<string,any>;
  for(const name of Object.keys(rawSnapshots).sort())restoreVolatile(rawSnapshots[name]?.function?.Configuration,
    expectedSnapshots[name]?.function?.Configuration,`cutover.snapshots.${name}.function`);
  restoreVolatile(raw.cutover.launchFunction?.Configuration,expected.cutover.launchFunction?.Configuration,'cutover.launchFunction');
  assert.deepEqual(raw,expected,'historical execution-cutover input differs beyond retained volatile metadata');
  return structuredClone(raw);
}
export function createAdaptiveExecutionCutoverPorts(plan:ReleaseTransactionPlan,raw:ExecutionCutoverReleaseInput,d:ExecutionCutoverDependencies){
  const c=composeAdaptiveExecutionCutoverRelease(raw),{input,projection}=c,i=input.cutover;assert.equal(plan.phase,'execution-cutover');
  const transactionInput=d.historicalInputCompatibility?
    verifyExecutionCutoverHistoricalInputCompatibility(plan,raw,c,d.historicalInputCompatibility):input;
  if(!d.historicalInputCompatibility)assert.equal(plan.inputHash,c.inputHash);
  assert.equal(typeof d.readiness,'function','activation readiness inspector required');
  async function inspect(template:any,inventory:ReleaseInventory,call:ReleaseAwsCall,stage:'before'|'after'){
    const readiness=await d.readiness(input,stage,call);assert(Number.isSafeInteger(readiness.at)&&readiness.at<=d.now()&&d.now()-readiness.at<=300);
    assert.equal(readiness.inputHash,plan.inputHash);assert.equal(readiness.scheduledWatchdogInvocationsApproved,true);
    for(const key of ['financialEvidenceHash','quiescenceEvidenceHash','approvalEvidenceHash'] as const)assert.match(readiness[key],/^sha256:[a-f0-9]{64}$/);
    const ref=parseAdaptiveLaunchReference(i.launchReference),obj=await call('s3:get-object',{Bucket:`adaptive-rho-dev-artifacts-${input.account}-us-east-1`,ExpectedBucketOwner:input.account,
      Key:ref.key,VersionId:ref.version,ChecksumMode:'ENABLED'});
    assert.equal(obj.VersionId,ref.version);assert.equal(obj.ContentLength,ref.bytes);assert.equal(obj.ServerSideEncryption,'AES256');
    assert.equal(contentHash(Buffer.from(obj.Body)),ref.sha256);assert.equal(Buffer.from(obj.Body).toString('utf8'),i.capsuleRaw);
    const retained:Record<string,any>={};
    for(const id of c.retainedIds){const v=input.retained[id],arn=input.beforeInventory[id].physicalId;
      const actual=input.before.Resources[id].Type==='AWS::Lambda::Version'?retainedExecutionLambdaSemanticProof(id,await call('lambda:get-function',{FunctionName:arn})):
        upstreamWorkflowProof(await call('stepfunctions:describe-state-machine',{stateMachineArn:arn}));
      assert.deepEqual(actual,v.Configuration?retainedExecutionLambdaSemanticProof(id,v):upstreamWorkflowProof(v),'retained cutover version drift');retained[id]=actual;}
    const workflow=await call('stepfunctions:describe-state-machine',{stateMachineArn:inventory.AdaptiveControllerWorkflow.physicalId});
    assert.deepEqual({...upstreamWorkflowProof(workflow),stateMachineArn:i.controllerWorkflowArn},upstreamWorkflowProof(i.controllerWorkflow),'controller definition drift');
    const functions:Record<string,any>={};
    for(const id of executionCutoverFunctionIds){const p=template.Resources[id].Properties,actual=latestProof(await call('lambda:get-function',{FunctionName:p.FunctionName}));
      assert.deepEqual(actual,input.latest[id],'latest function drift: '+id);
      const concurrency=await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName});assert.equal(concurrency.ReservedConcurrentExecutions,p.ReservedConcurrentExecutions);
      functions[id]={function:actual,concurrency};}
    const iam=await inspectReleaseIamDocuments(template,inventory,input.account,[...roles,'WatchdogRole03EFD797'],call);
    // The gateway authenticates ECS callers with the task-role session id.
    // Pin the worker role identity, not the unrelated Lambda execution role.
    const workerRole=(await call('iam:get-role',{RoleName:'adaptive-rho-dev-adaptive-worker'})).Role;assert.equal(workerRole.RoleId,i.plan.profile.gateway.roleId);
    const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
    assert.equal(alias.FunctionVersion,stage==='after'?i.plan.profile.gateway.functionVersion:input.beforeInventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1));
    assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
    const url=await call('lambda:get-function-url-config',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Qualifier:'worker-ingress'});
    assert.equal(url.FunctionUrl,`https://${i.plan.profile.gateway.urlDomain}/`);assert.equal(url.AuthType,'AWS_IAM');assert.equal(url.InvokeMode,'BUFFERED');
    assert.equal(url.FunctionArn,`arn:aws:lambda:us-east-1:${input.account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`);assert(!url.Cors);
    const oldTask=await call('ecs:describe-task-definition',{taskDefinition:i.plan.profile.runtime.taskDefinition,include:['TAGS']});assert.deepEqual(oldTask,input.worker,'old pinned task changed');
    const newTask=await call('ecs:describe-task-definition',{taskDefinition:inventory[workerId].physicalId,include:['TAGS']});
    assert.match(inventory[workerId].physicalId,new RegExp(`^arn:aws:ecs:us-east-1:${input.account}:task-definition/${input.worker.taskDefinition.family}:[1-9][0-9]*$`));
    assert.equal(newTask.taskDefinition.taskDefinitionArn,inventory[workerId].physicalId);assert.equal(newTask.taskDefinition.revision,Number(inventory[workerId].physicalId.split(':').at(-1)));
    assert.deepEqual(sameScientificTaskRevision(newTask),sameScientificTaskRevision(input.worker),'dependent worker revision drift');retained.worker=oldTask;
    const resolve=(v:any)=>resolveReleaseIamValue(v,template,inventory,input.account),p=template.Resources[ruleId].Properties,
      rule=await call('events:describe-rule',{Name:p.Name}),targets=await call('events:list-targets-by-rule',{Rule:p.Name,Limit:100});
    assert.equal(rule.Arn,`arn:aws:events:us-east-1:${input.account}:rule/${p.Name}`);assert.equal(rule.Name,p.Name);assert.equal(rule.EventBusName,'default');
    for(const key of ['ScheduleExpression','State'])assert.equal(rule[key],p[key]);assert(!rule.EventPattern&&!rule.ManagedBy&&!rule.RoleArn);assert(!targets.NextToken);
    assert.deepEqual(targets.Targets,resolve(p.Targets),'watchdog target drift');
    const ap=template.Resources[alarmId].Properties,alarms=await call('cloudwatch:describe-alarms',{AlarmNames:[ap.AlarmName]});
    assert(!alarms.NextToken);assert.equal(alarms.MetricAlarms?.length,1);assert(!alarms.CompositeAlarms?.length);const alarm=alarms.MetricAlarms[0];
    for(const key of Object.keys(ap).filter(k=>k!=='Tags'))assert.deepEqual(alarm[key],resolve(ap[key]),'alarm drift: '+key);
    assert.equal(alarm.ActionsEnabled,ap.ActionsEnabled??true);assert.deepEqual(alarm.OKActions??[],ap.OKActions??[]);assert.deepEqual(alarm.InsufficientDataActions??[],ap.InsufficientDataActions??[]);
    let invocationPolicy:any,asyncInvokeConfig:any;
    if(stage==='after'){const response=await call('lambda:get-policy',{FunctionName:projection.watchdogArn});invocationPolicy=decodeReleasePolicy(response.Policy);
      assert.equal(invocationPolicy.Version,'2012-10-17');assert.equal(invocationPolicy.Statement?.length,1);
      const {Sid,...statement}=invocationPolicy.Statement[0];assert.equal(typeof Sid,'string');assert.deepEqual(statement,{Effect:'Allow',Principal:{Service:'events.amazonaws.com'},
        Action:'lambda:InvokeFunction',Resource:projection.watchdogArn,Condition:{StringEquals:{'AWS:SourceAccount':input.account},ArnLike:{'AWS:SourceArn':rule.Arn}}});
      asyncInvokeConfig=await call('lambda:get-function-event-invoke-config',{FunctionName:'adaptive-rho-dev-adaptive-watchdog',Qualifier:i.plan.profile.watchdog.functionVersion});
      assert.deepEqual(asyncInvokeConfig,{FunctionArn:projection.watchdogArn,MaximumRetryAttempts:0,MaximumEventAgeInSeconds:60});}
    return {qualified:{functions,iam,alias,url,newTask,workflow,rule,targets,alarm,invocationPolicy,asyncInvokeConfig,readiness,scheduledWatchdogEnabled:stage==='after',launchAuthorized:false},retained};
  }
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:projection.template,beforeInventory:input.beforeInventory,
    otherInventory:input.otherInventory,input:transactionInput,effects:c.effects},{...d,
    review:(s,x,t)=>{reviewAdaptiveCutoverRelease(plan.stack,input.before,projection,c.effects,s,x,t);},
    async inspectResources(inventory,call){await inspect(input.before,inventory,call,'before');},
    async readback(inventory,call){return inspect(projection.template,inventory,call,'after');},
  });
}
