import test from 'node:test';import assert from 'node:assert/strict';
import {executionCutoverSimulator} from './fixtures/adaptive-execution-cutover.js';
import {composeAdaptiveExecutionCutoverRelease,createAdaptiveExecutionCutoverPorts,retainedExecutionLambdaProof,verifyExecutionCutoverHistoricalInputCompatibility} from '../scripts/support/adaptive-execution-cutover-ports.js';
import {reviewAdaptiveCutoverRelease} from '../lib/adaptive-cutover-release-review.js';
import {adaptiveReleaseCutoverReadScope} from '../scripts/support/adaptive-release-aws-session.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
const writes=(f:any)=>f.calls.filter((v:any)=>['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(v.op));
const watchdogPermission='WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1';
for(const dependent of [false,true])test('execution cutover consumes observed binding receipts and validates scheduled activation; dependent='+dependent,async()=>{
  const f=await executionCutoverSimulator(dependent);assert.equal((await f.run()).status,'complete');assert.equal(writes(f).length,3);
  assert.equal(f.c.projection.modified.length,15);assert.deepEqual(f.c.projection.added,['AdaptiveWatchdogSchedulePermission','AdaptiveWatchdogAsyncInvokeConfig']);assert.equal(f.c.effects.watchdogWillBeInvoked,true);
  assert(f.calls.some(x=>x.op==='lambda:get-policy'));assert(f.calls.some(x=>x.op==='events:list-targets-by-rule'));
  assert(f.calls.some(x=>x.op==='iam:get-role'&&x.input.RoleName==='adaptive-rho-dev-adaptive-worker'));
  assert(f.calls.length+3<=1000,'phase plus credential acquisitions exceeds the bounded AWS session');
  const n=f.calls.length;assert.equal((await f.run()).status,'already-complete');assert.equal(f.calls.length,n);
  assert(!JSON.stringify(f.saved).includes('000000000000'));assert(!f.calls.some(x=>/^(?:lambda:invoke|stepfunctions:start-execution|ecs:run-task|dynamodb:put-item)$/.test(x.op)));
});
for(const fault of ['active-task','capsule-bytes','role-id','alias-weight','url','schedule','targets','targets-page','alarm','stale-readiness','no-schedule-approval','events:describe-rule','lambda:get-function-url-config'])test('cutover fails before first cloud write: '+fault,async()=>{
  const f=await executionCutoverSimulator();f.state.fault=fault;await assert.rejects(f.run());assert.equal(writes(f).length,0);
});
for(const fault of ['iam-drift','function-drift','concurrency','old-task-inactive','new-task-drift','invocation-policy','async-invoke-config'])test('cutover withholds completion for readback drift: '+fault,async()=>{
  const f=await executionCutoverSimulator(true);f.state.fault=fault;await assert.rejects(f.run());assert.equal(writes(f).length,3);assert(!f.previous.records.has('execution-cutover/complete'));
});
test('cutover preview mismatch stops before execution',async()=>{const f=await executionCutoverSimulator();f.state.fault='extra-change';await assert.rejects(f.run());assert.equal(writes(f).length,2);});
for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])test('cutover lost ACK is reconciled without replay: '+op,async()=>{
  const f=await executionCutoverSimulator();f.state.lostAck=op;await assert.rejects(f.run(),/lost acknowledgement/);await f.run('reconcile');
  const result=await f.run();assert(['complete','already-complete'].includes(result.status));assert.equal(writes(f).filter((x:any)=>x.op===op).length,1);
});
test('pending cutover resumes read-only to completion',async()=>{const f=await executionCutoverSimulator();f.state.pending=true;assert.equal((await f.run()).status,'pending-readback');
  f.state.pending=false;assert.equal((await f.run('reconcile')).status,'complete');assert.equal(writes(f).length,3);});
test('cutover static inputs cannot omit retained versions, spoof tasks or omit readiness gate',async()=>{
  const f=await executionCutoverSimulator();for(const mutate of [(x:any)=>delete x.retained[Object.keys(x.retained)[0]],(x:any)=>x.worker.taskDefinition.taskDefinitionArn+='9',
    (x:any)=>x.latest.AdaptiveLaunchFunction.Configuration.Timeout++,(x:any)=>x.cutover.launchFunction.Configuration.FunctionArn+='9']){
    const bad=structuredClone(f.input);mutate(bad);assert.throws(()=>composeAdaptiveExecutionCutoverRelease(bad));}
  assert.throws(()=>createAdaptiveExecutionCutoverPorts(f.plan,f.input,{} as any),/readiness/);
});
test('cutover accepts only exact idle state for pre-existing retained Lambda versions',async()=>{
  const f=await executionCutoverSimulator(),id='AdaptiveGatewayFoundationVersion',retained=f.input.retained[id];
  retained.Configuration.State='Inactive';retained.Configuration.StateReasonCode='Idle';
  retained.Configuration.StateReason='The function is currently idle.';
  assert.doesNotThrow(()=>composeAdaptiveExecutionCutoverRelease(f.input));
  for(const mutate of [
    (v:any)=>v.Configuration.State='Pending',
    (v:any)=>v.Configuration.State='Failed',
    (v:any)=>v.Configuration.StateReasonCode='FunctionError',
    (v:any)=>v.Configuration.StateReason='The function is not idle.',
  ]){const bad=structuredClone(f.input);mutate(bad.retained[id]);assert.throws(()=>composeAdaptiveExecutionCutoverRelease(bad));}
});
test('cutover ignores only volatile retained Lambda metadata during post-deploy readback',async()=>{
  const accepted=await executionCutoverSimulator();accepted.state.fault='retained-volatile';
  assert.equal((await accepted.run()).status,'complete');
  const rejected=await executionCutoverSimulator();rejected.state.fault='retained-code-drift';
  await assert.rejects(rejected.run(),/retained cutover version drift/);
  assert(!rejected.previous.records.has('execution-cutover/complete'));
});
test('execution-cutover recovery accepts only the exact historical volatile-metadata delta',async()=>{
  const f=await executionCutoverSimulator(),historical=structuredClone(f.c.input);
  for(const [id,resource] of Object.entries<any>(historical.before.Resources))if(resource.Type==='AWS::Lambda::Version'&&id.startsWith('Adaptive')){
    historical.retained[id].Configuration.LastModified='2026-09-24T18:44:18.000+0000';
    historical.retained[id].Configuration.RevisionId='historical-'+id;
  }
  for(const [name,snapshot] of Object.entries<any>(historical.cutover.snapshots)){
    snapshot.function.Configuration.LastModified='2026-09-24T18:44:18.000+0000';snapshot.function.Configuration.RevisionId='snapshot-'+name;
  }
  historical.cutover.launchFunction.Configuration.LastModified='2026-10-02T16:44:41.000+0000';historical.cutover.launchFunction.Configuration.RevisionId='historical-launch';
  const historicalInputHash=releaseHash(historical),plan={...f.plan,inputHash:historicalInputHash},binding={historicalInputHash,normalizedInputHash:f.c.inputHash};
  assert.deepEqual(verifyExecutionCutoverHistoricalInputCompatibility(plan,historical,f.c,binding),historical);
  const missing=structuredClone(historical);delete missing.retained.AdaptiveGatewayFoundationVersion.Configuration.RevisionId;
  assert.throws(()=>verifyExecutionCutoverHistoricalInputCompatibility({...plan,inputHash:releaseHash(missing)},missing,f.c,
    {historicalInputHash:releaseHash(missing),normalizedInputHash:f.c.inputHash}),/missing historical RevisionId/);
  const wrong=structuredClone(historical);wrong.retained.AdaptiveGatewayFoundationVersion.Code.ResolvedImageUri+='-changed';
  assert.throws(()=>verifyExecutionCutoverHistoricalInputCompatibility(plan,wrong,f.c,binding),/historical execution-cutover input bytes changed/);
  assert.throws(()=>verifyExecutionCutoverHistoricalInputCompatibility(plan,historical,f.c,{...binding,normalizedInputHash:releaseHash('wrong')}),
    /normalized execution-cutover input changed/);
});
test('cutover keeps runtime and newly installed launch versions active-only',async()=>{
  const f=await executionCutoverSimulator(),idle=structuredClone(f.input.retained.AdaptiveGatewayFoundationVersion);
  idle.Configuration.State='Inactive';idle.Configuration.StateReasonCode='Idle';idle.Configuration.StateReason='The function is currently idle.';
  assert.throws(()=>retainedExecutionLambdaProof('AdaptiveGatewayRuntimeVersionFixture',idle));
  const bad=structuredClone(f.input),v=bad.retained.AdaptiveLaunchOperationalVersion;
  v.Configuration.State='Inactive';v.Configuration.StateReasonCode='Idle';v.Configuration.StateReason='The function is currently idle.';
  assert.throws(()=>composeAdaptiveExecutionCutoverRelease(bad));
  const latest=structuredClone(f.input);latest.latest.AdaptiveLaunchFunction.Configuration.State='Inactive';
  latest.latest.AdaptiveLaunchFunction.Configuration.StateReasonCode='Idle';latest.latest.AdaptiveLaunchFunction.Configuration.StateReason='The function is currently idle.';
  assert.throws(()=>composeAdaptiveExecutionCutoverRelease(latest));
});
test('cutover resolves exact template environment intrinsics and rejects unsupported ones',async()=>{
  const f=await executionCutoverSimulator();
  const environment=f.input.before.Resources.Watchdog5D8A444B.Properties.Environment;
  assert.deepEqual(f.input.latest.Watchdog5D8A444B.Configuration.Environment.Variables.EXECUTION_CLUSTER_ARN,
    `arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution`);
  environment.Variables.EXECUTION_CLUSTER_ARN={'Fn::Sub':'${ExecutionCluster.Arn}'};
  assert.throws(()=>composeAdaptiveExecutionCutoverRelease(f.input),/unsupported IAM intrinsic/);
});
test('cutover normalizes an omitted image configuration only when the template has no override',async()=>{
  const f=await executionCutoverSimulator(),id='ScientificV2ValidatorFunction';
  assert.equal(f.input.before.Resources[id].Properties.PackageType,'Image');
  assert.equal(f.input.before.Resources[id].Properties.ImageConfig,undefined);
  delete f.input.latest[id].Configuration.ImageConfigResponse;
  assert.doesNotThrow(()=>composeAdaptiveExecutionCutoverRelease(f.input));
  f.input.latest[id].Configuration.ImageConfigResponse={ImageConfig:{Command:['unapproved.handler']}};
  assert.throws(()=>composeAdaptiveExecutionCutoverRelease(f.input));
});
test('both views reject URL replacement, unsafe task deletion, unreviewed properties and missing effects',async()=>{
  const f=await executionCutoverSimulator(true);for(const mutate of [(v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveGatewayUrl').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveWorkerTask').ResourceChange.PolicyAction='ReplaceAndDelete',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveLaunchFunction').ResourceChange.Details[0].Target.Name='Code',
    (v:any)=>v.Changes.shift()]){const a=f.views(),b=structuredClone(a);mutate(b);assert.throws(()=>reviewAdaptiveCutoverRelease(f.plan.stack,f.input.before,f.c.projection,f.c.effects,a,b,f.c.projection.template));}
});
test('cutover accepts only the exact intrinsic/passive-workflow two-view orientation',async()=>{
  const f=await executionCutoverSimulator(true),effects=structuredClone(f.c.effects),standard=f.views(),detailed=f.views(),
    workflows=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
  effects.equivalent[watchdogPermission]=['FunctionName','SourceArn'];for(const id of workflows){
    if(id!=='AdaptiveControllerWorkflow')effects.equivalent[id]=['Definition'];assert.deepEqual(effects.equivalent[id],['Definition']);}
  const row=(id:string,name:string,replacement='False')=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,
    ResourceType:f.c.projection.template.Resources[id].Type,Action:'Modify',Replacement:replacement,Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:name,
      RequiresRecreation:replacement==='Conditional'?'Conditionally':'Never'},Evaluation:'Static',ChangeSource:'DirectModification'}]}});
  const permissionRow=standard.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===watchdogPermission).ResourceChange;
  permissionRow.Replacement='Conditional';for(const detail of permissionRow.Details)detail.Target.RequiresRecreation='Always';
  standard.Changes=standard.Changes.filter((x:any)=>!workflows.includes(x.ResourceChange.LogicalResourceId));
  detailed.Changes=detailed.Changes.filter((x:any)=>!['AdaptiveGatewayUrl','AdaptiveWorkerTask',watchdogPermission].includes(x.ResourceChange.LogicalResourceId));
  detailed.Changes=detailed.Changes.filter((x:any)=>!workflows.includes(x.ResourceChange.LogicalResourceId));
  for(const id of workflows)detailed.Changes.push(row(id,'Definition'));
  assert.doesNotThrow(()=>reviewAdaptiveCutoverRelease(f.plan.stack,f.input.before,f.c.projection,effects,standard,detailed,f.c.projection.template));
  detailed.Changes.pop();assert.throws(()=>reviewAdaptiveCutoverRelease(f.plan.stack,f.input.before,f.c.projection,effects,standard,detailed,f.c.projection.template),/partial, extra or incompatible/);
});
test('controller workflow dependency is exact, passive and semantically unchanged',async()=>{
  const f=await executionCutoverSimulator(true),id='AdaptiveControllerWorkflow',review=(projection:any,standard:any,detailed:any)=>
    reviewAdaptiveCutoverRelease(f.plan.stack,f.input.before,projection,f.c.effects,standard,detailed,projection.template),
    views=()=>{const standard=f.views(),detailed=f.views(),intrinsic=['AdaptiveGatewayUrl','AdaptiveWorkerTask',watchdogPermission],
      workflows=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
      standard.Changes=standard.Changes.filter((x:any)=>!workflows.includes(x.ResourceChange.LogicalResourceId));
      detailed.Changes=detailed.Changes.filter((x:any)=>!intrinsic.includes(x.ResourceChange.LogicalResourceId));
      detailed.Changes=detailed.Changes.filter((x:any)=>!workflows.includes(x.ResourceChange.LogicalResourceId));
      for(const workflow of workflows)detailed.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:workflow,
        ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:'Definition',
          RequiresRecreation:'Never',Path:'/Properties/Definition'},Evaluation:'Static',ChangeSource:'DirectModification'}]}});
      return {standard,detailed};};
  assert.deepEqual(f.c.effects.equivalent[id],['Definition']);
  assert.deepEqual(f.c.projection.template.Resources[id],f.input.before.Resources[id]);
  {const {standard,detailed}=views();assert.doesNotThrow(()=>review(f.c.projection,standard,detailed));}
  for(const mutate of [
    (row:any)=>row.Replacement='Conditional',
    (row:any)=>row.Details[0].Target.Name='RoleArn',
    (row:any)=>row.Details[0].Target.RequiresRecreation='Always',
    (row:any)=>row.Details[0].Evaluation='Dynamic',
    (row:any)=>row.Details[0].ChangeSource='ResourceAttribute',
    (row:any)=>row.Details[0].CausingEntity='AdaptiveControllerRole.Arn',
  ]){const {standard,detailed}=views(),row=detailed.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===id).ResourceChange;
    mutate(row);assert.throws(()=>review(f.c.projection,standard,detailed));}
  const changed=structuredClone(f.c.projection);changed.template.Resources[id].Properties.Definition.TimeoutSeconds++;
  {const {standard,detailed}=views();assert.throws(()=>review(changed,standard,detailed));}
});
test('cutover accepts only the exact unchanged watchdog permission dependency',async()=>{
  const f=await executionCutoverSimulator(true),review=(projection:any,standard:any,detailed:any)=>reviewAdaptiveCutoverRelease(
    f.plan.stack,f.input.before,projection,f.c.effects,standard,detailed,projection.template);
  assert.deepEqual(f.c.effects.equivalent[watchdogPermission],['FunctionName','SourceArn']);
  assert.deepEqual(f.c.projection.template.Resources[watchdogPermission],f.input.before.Resources[watchdogPermission]);
  assert.doesNotThrow(()=>review(f.c.projection,f.views(),f.views()));
  for(const mutate of [
    (row:any)=>row.Action='Add',
    (row:any)=>row.Replacement='True',
    (row:any)=>row.Details[0].Target.Name='Action',
    (row:any)=>row.Details.pop(),
    (row:any)=>row.Details.find((x:any)=>x.Target.Name==='SourceArn').CausingEntity='OtherRule.Arn',
    (row:any)=>row.Details.find((x:any)=>x.Target.Name==='FunctionName').Evaluation='Static',
    (row:any)=>row.Details.find((x:any)=>x.Target.Name==='SourceArn').ChangeSource='DirectModification',
  ]){const a=f.views(),b=f.views();for(const view of [a,b])mutate(view.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===watchdogPermission).ResourceChange);
    assert.throws(()=>review(f.c.projection,a,b));}
  const changed=structuredClone(f.c.projection);
  changed.template.Resources[watchdogPermission].Properties.Principal='sns.amazonaws.com';
  assert.throws(()=>review(changed,f.views(),f.views()));
  const unknown=f.views();unknown.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:'UnknownWatchdogPermission',ResourceType:'AWS::Lambda::Permission',
    Action:'Modify',Replacement:'Conditional',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:'FunctionName',RequiresRecreation:'Conditionally'}}]}});
  assert.throws(()=>review(f.c.projection,f.views(),unknown));
});
test('retained worker dependency requires the exact URL and role intrinsic pair',async()=>{
  const f=await executionCutoverSimulator(true),review=(a:any,b:any)=>reviewAdaptiveCutoverRelease(
    f.plan.stack,f.input.before,f.c.projection,f.c.effects,a,b,f.c.projection.template);
  assert.deepEqual(f.c.effects.equivalent.AdaptiveWorkerTask,['ContainerDefinitions','TaskRoleArn']);
  assert.doesNotThrow(()=>review(f.views(),f.views()));
  for(const mutate of [
    (row:any)=>row.Details.pop(),
    (row:any)=>row.Details.push({...row.Details[0],Target:{...row.Details[0].Target,Name:'Cpu'}}),
    (row:any)=>row.Replacement='False',
    (row:any)=>row.Details.find((x:any)=>x.Target.Name==='ContainerDefinitions').CausingEntity='AdaptiveGatewayFunction.Arn',
    (row:any)=>row.Details.find((x:any)=>x.Target.Name==='TaskRoleArn').ChangeSource='DirectModification',
  ]){const a=f.views(),b=f.views(),row=b.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveWorkerTask').ResourceChange;
    mutate(row);assert.throws(()=>review(a,b));}
});
test('new read APIs remain scoped to the one watchdog, alarm and gateway',()=>{
  const a='000000000000';adaptiveReleaseCutoverReadScope(a,'events:describe-rule',{Name:'adaptive-rho-dev-execution-watchdog-tick'});
  adaptiveReleaseCutoverReadScope(a,'lambda:get-function-event-invoke-config',{FunctionName:'adaptive-rho-dev-adaptive-watchdog',Qualifier:'2'});
  assert.throws(()=>adaptiveReleaseCutoverReadScope(a,'events:describe-rule',{Name:'other'}));
  assert.throws(()=>adaptiveReleaseCutoverReadScope(a,'events:list-targets-by-rule',{Rule:'adaptive-rho-dev-execution-watchdog-tick',Limit:100,NextToken:'x'}));
  assert.throws(()=>adaptiveReleaseCutoverReadScope(a,'lambda:get-policy',{FunctionName:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-watchdog:$LATEST`}));
  assert.throws(()=>adaptiveReleaseCutoverReadScope(a,'lambda:get-function-event-invoke-config',{FunctionName:'adaptive-rho-dev-adaptive-watchdog',Qualifier:'$LATEST'}));
  assert.throws(()=>adaptiveReleaseCutoverReadScope(a,'lambda:get-function-url-config',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Qualifier:'other'}));
});
