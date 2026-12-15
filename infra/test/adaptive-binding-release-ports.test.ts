import test from 'node:test';import assert from 'node:assert/strict';
import {bindingSimulator,bindingFixture,bindingAccount} from './fixtures/adaptive-binding-release.js';
import {composeAdaptiveBindingRelease} from '../scripts/support/adaptive-binding-release-ports.js';
import {adaptiveReleaseExpectedS3Absence,adaptiveReleaseS3Scope,createAdaptiveReleaseAwsSession} from '../scripts/support/adaptive-release-aws-session.js';
import {patchAdaptiveExecutionCutover} from '../lib/adaptive-execution-cutover.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {reviewAdaptiveBindingAddOnly} from '../lib/adaptive-operational-binding.js';

test('controller then launch consume observed version37 and actual capsule bytes, stay inert, report version49',async()=>{
  const s=bindingSimulator(),first=s.begin('controller-binding');assert.equal((await first.run()).status,'complete');
  const second=s.begin('launch-binding');assert.equal((await second.run()).status,'complete');
  assert.equal((second.input.recipe as any).workflow.stateMachineArn,s.observed['controller-binding'].workflow.stateMachineArn);
  assert.match(s.observed['controller-binding'].workflow.stateMachineArn,/:37$/);assert.match(s.observed['launch-binding'].function.Configuration.FunctionArn,/:49$/);
  assert.equal(s.observed['launch-binding'].concurrency.ReservedConcurrentExecutions,0);assert.equal(s.observed['launch-binding'].financialEvidenceVerified,false);
  const reads=s.calls.filter(x=>x.op==='s3:get-object'&&String(x.input.Key).startsWith('adaptive-launch/'));assert(reads.length>=2);assert(reads.every(x=>x.input.VersionId==='LOCAL_CAPSULE_VERSION'));
  assert.equal(s.calls.filter(x=>x.op==='cloudformation:execute-change-set').length,2);assert(!s.calls.some(x=>/invoke|start-execution|run-task|put-role-policy/.test(x.op)));
  assert(!JSON.stringify(s.saved).includes(bindingAccount));const count=s.calls.length;assert.equal((await second.run()).status,'already-complete');assert.equal(s.calls.length,count);
});
test('launch renewal replaces only the retained operational Lambda version and preserves the old version',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();await s.begin('launch-binding').run();
  const oldArn=s.state.inventory.AdaptiveLaunchOperationalVersion.physicalId,oldSnapshot=structuredClone(s.immutable.get(oldArn));
  for(const key of [...s.records.keys()])if(key.startsWith('launch-binding/'))s.records.delete(key);
  const renewal=s.begin('launch-binding',2600);
  assert.deepEqual(renewal.c.effects,{added:[],modified:['AdaptiveLaunchFunction','AdaptiveLaunchOperationalVersion'],removed:[]});
  assert.equal((await renewal.run()).status,'complete');
  const nextArn=s.state.inventory.AdaptiveLaunchOperationalVersion.physicalId;
  assert.match(oldArn,/:49$/);assert.match(nextArn,/:50$/);assert.notEqual(nextArn,oldArn);
  assert.deepEqual(s.immutable.get(oldArn),oldSnapshot);assert(s.immutable.has(nextArn));
  assert(s.calls.some(x=>x.op==='lambda:get-function'&&x.input.FunctionName===oldArn),'retained old version was not read');
  assert(s.calls.some(x=>x.op==='lambda:get-function'&&x.input.FunctionName===nextArn),'new qualified version was not read');
  assert.equal(s.calls.filter(x=>x.op==='cloudformation:execute-change-set').length,3);
});
for(const fault of ['version-not-replaced','foreign-version-identity'] as const)test('launch renewal completion rejects '+fault,async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();await s.begin('launch-binding').run();
  for(const key of [...s.records.keys()])if(key.startsWith('launch-binding/'))s.records.delete(key);
  const renewal=s.begin('launch-binding',2600);s.state.fault=fault;
  await assert.rejects(renewal.run());assert(!s.records.has('launch-binding/complete'));
});
test('launch renewal refuses a missing retained old Lambda version before writes',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();await s.begin('launch-binding').run();
  for(const key of [...s.records.keys()])if(key.startsWith('launch-binding/'))s.records.delete(key);
  const oldArn=s.state.inventory.AdaptiveLaunchOperationalVersion.physicalId,renewal=s.begin('launch-binding',2600),writes=s.calls.filter(x=>x.op==='s3:put-object').length;
  s.immutable.delete(oldArn);await assert.rejects(renewal.run());assert.equal(s.calls.filter(x=>x.op==='s3:put-object').length,writes);
});
test('launch renewal refuses changed Lambda version retention semantics',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();await s.begin('launch-binding').run();
  for(const key of [...s.records.keys()])if(key.startsWith('launch-binding/'))s.records.delete(key);
  delete s.state.template.Resources.AdaptiveLaunchOperationalVersion.UpdateReplacePolicy;
  assert.throws(()=>s.begin('launch-binding',2600));
});
test('six-start timing decision reaches complete execution-cutover projection; absent or edited decision remains rejected',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();const f=s.begin('launch-binding');await f.run();
  const r=f.input.recipe;assert.equal(r.phase,'launch-binding');
  const i={plan:f.input.plan,controllerPlan:f.input.controllerPlan??f.input.plan,snapshots:f.input.snapshots,controllerWorkflowArn:r.workflow.stateMachineArn,controllerWorkflow:r.workflow,
    launchFunction:s.observed['launch-binding'].function,launchConcurrency:s.observed['launch-binding'].concurrency,launchReference:r.reference,capsuleRaw:r.capsuleRaw,
    configurationHash:JSON.parse(JSON.parse(r.capsuleRaw).envelope).configurationHash,month:'2026-09',
    legacyWatchdogPolicyHash:releaseHash(s.state.template.Resources.WatchdogRoleDefaultPolicy9C5B5B24.Properties.PolicyDocument)};
  assert.throws(()=>patchAdaptiveExecutionCutover(s.state.template,releaseHash(s.state.template),i,f.input.hostImage),/six-start/);
  const result=patchAdaptiveExecutionCutover(s.state.template,releaseHash(s.state.template),i,f.input.hostImage,f.input.timingDecision);
  assert.equal(result.deployable,false);assert.equal(result.launchAuthorized,false);assert.equal(result.financialEvidenceVerified,false);
  assert.equal(result.watchdogWillBeInvoked,true);assert.equal(result.modified.length,15);
  const bad=structuredClone(f.input.timingDecision!);bad.decision=Buffer.from(Buffer.from(bad.decision).toString().replace('"maximumWorkerStarts": 6','"maximumWorkerStarts": 7'));
  assert.throws(()=>patchAdaptiveExecutionCutover(s.state.template,releaseHash(s.state.template),i,f.input.hostImage,bad));
});
for(const phase of ['controller-binding','launch-binding'] as const)for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])
  test(phase+' reconciles lost '+op+' acknowledgement without resending',async()=>{
    const s=bindingSimulator();if(phase==='launch-binding')await s.begin('controller-binding').run();const f=s.begin(phase);
    const prior=s.calls.filter(x=>x.op===op).length;s.state.lostAck=op;await assert.rejects(f.run(),/lost acknowledgement/);
    await f.run('reconcile');await f.run();assert.equal(s.calls.filter(x=>x.op===op).length,prior+1);assert(s.records.has(phase+'/complete'));
  });
for(const fault of ['lambda:get-function','lambda:get-function-concurrency','stepfunctions:describe-state-machine','s3:get-object','cloudformation:execute-change-set'])
  test('binding AccessDenied stops immediately: '+fault,async()=>{
    const s=bindingSimulator();await s.begin('controller-binding').run();const f=s.begin('launch-binding');s.state.fault=fault;
    await assert.rejects(f.run(),/AccessDenied/);assert.equal(s.calls.at(-1)?.op,fault);assert(!s.records.has('launch-binding/complete'));
  });
for(const fault of ['active-before','alias-drift','retained-drift','capsule-drift','workflow-drift'])test('binding preflight rejects '+fault+' before writes',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();const f=s.begin('launch-binding'),before=s.calls.filter(x=>x.op==='s3:put-object').length;
  s.state.fault=fault;await assert.rejects(f.run());assert.equal(s.calls.filter(x=>x.op==='s3:put-object').length,before);
});
test('binding rejects unexpected detailed changes and drifted deployed launch without receipt',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();const f=s.begin('launch-binding');s.state.fault='extra-change';
  await assert.rejects(f.run());assert.equal(s.state.executed,false);s.state.fault='launch-drift';await assert.rejects(f.run());assert.equal(s.state.executed,true);
  assert(!s.records.has('launch-binding/complete'));
});
test('both binding reviews reject removal, replacement, hidden extra resource and altered whole template',async()=>{
  for(const phase of ['controller-binding','launch-binding'] as const){const s=bindingSimulator();if(phase==='launch-binding')await s.begin('controller-binding').run();const f=s.begin(phase);
    const v=s.views();assert.equal(reviewAdaptiveBindingAddOnly(v,v,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added).reviewPassed,true);
    for(const mutate of [(x:any)=>x.Changes[0].ResourceChange.Action='Remove',(x:any)=>x.Changes[0].ResourceChange.Replacement='True',(x:any)=>x.Changes.push(x.Changes[0])]){
      const bad=structuredClone(v);mutate(bad);assert.throws(()=>reviewAdaptiveBindingAddOnly(v,bad,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added));}
    assert.throws(()=>reviewAdaptiveBindingAddOnly(v,v,{...f.c.projection.template,Description:'OTHER'},f.c.projection.template,f.input.before,f.c.effects.added));
  }
});
test('controller binding accepts only its phase-specific complete passive workflow Definition set',()=>{
  const s=bindingSimulator(),f=s.begin('controller-binding'),standard=s.views(),detailed=structuredClone(standard);
  const passive=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
  for(const id of passive)detailed.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:id,
    ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{
      Target:{Attribute:'Properties',Name:'Definition',RequiresRecreation:'Never',Path:'/Properties/Definition',AttributeChangeType:'Modify'},
      Evaluation:'Static',ChangeSource:'DirectModification'}]}});
  assert.equal(reviewAdaptiveBindingAddOnly(standard,detailed,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added).reviewPassed,true);
  const partial=structuredClone(detailed);partial.Changes.pop();
  assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,partial,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added));
  for(const mutate of [(v:any)=>v.Changes.at(-1).ResourceChange.Replacement='True',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].ChangeSource='ParameterReference',
    (v:any)=>v.Changes.push({...v.Changes.at(-1),ResourceChange:{...v.Changes.at(-1).ResourceChange,LogicalResourceId:'UnknownWorkflow'}})]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,bad,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added));
  }
  const changedBefore=structuredClone(f.input.before);changedBefore.Resources.ScientificV2LaunchWorkflow.Properties.Definition={changed:true};
  assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,detailed,f.c.projection.template,f.c.projection.template,changedBefore,f.c.effects.added));
});
test('launch binding accepts only the exact passive three-workflow Definition reevaluation observed in AWS',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();const f=s.begin('launch-binding'),standard=s.views(),detailed=structuredClone(standard),
    passive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
  for(const id of passive)detailed.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:id,
    ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{
      Target:{Attribute:'Properties',Name:'Definition',RequiresRecreation:'Never',Path:'/Properties/Definition',AttributeChangeType:'Modify'},
      Evaluation:'Static',ChangeSource:'DirectModification'}]}});
  assert.equal(reviewAdaptiveBindingAddOnly(standard,detailed,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added).reviewPassed,true);
  for(let keep=0;keep<passive.length;keep++){
    const partial=structuredClone(detailed);partial.Changes=partial.Changes.filter((row:any)=>row.ResourceChange.LogicalResourceId!==passive[keep]);
    assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,partial,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added));
  }
  for(const mutate of [(v:any)=>v.Changes.at(-1).ResourceChange.Replacement='True',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].Target.RequiresRecreation='Always',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].ChangeSource='ParameterReference',
    (v:any)=>v.Changes.at(-1).ResourceChange.Details[0].CausingEntity='Parameter',
    (v:any)=>v.Changes.push({...v.Changes.at(-1),ResourceChange:{...v.Changes.at(-1).ResourceChange,LogicalResourceId:'UnknownWorkflow'}})]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,bad,f.c.projection.template,f.c.projection.template,f.input.before,f.c.effects.added));
  }
  const changedBefore=structuredClone(f.input.before);changedBefore.Resources.AdaptiveControllerWorkflow.Properties.Definition={changed:true};
  assert.throws(()=>reviewAdaptiveBindingAddOnly(standard,detailed,f.c.projection.template,f.c.projection.template,changedBefore,f.c.effects.added));
});
test('binding requires exact actual host version slots, retained proof and approved timing',()=>{
  for(const mutate of [(x:any)=>x.hostVersionIds.controller=x.hostVersionIds.gateway,(x:any)=>delete x.retained.AdaptiveGatewayFoundationVersion,
    (x:any)=>x.snapshots.controller.function.Configuration.FunctionArn+='9',(x:any)=>x.hostImage=releaseHash('other')]){
    const f=bindingFixture();mutate(f);assert.throws(()=>composeAdaptiveBindingRelease(f));}
});
test('binding accepts only an exactly idle inactive pre-existing retained Lambda version',()=>{
  const f=bindingFixture(),retained=f.retained.AdaptiveGatewayFoundationVersion;
  retained.Configuration.State='Inactive';retained.Configuration.StateReasonCode='Idle';
  retained.Configuration.StateReason='The function is currently idle.';
  assert.equal(composeAdaptiveBindingRelease(f).input.retained.AdaptiveGatewayFoundationVersion.Configuration.State,'Inactive');
  for(const mutate of [(v:any)=>v.Configuration.State='Pending',(v:any)=>v.Configuration.State='Failed',
    (v:any)=>v.Configuration.StateReasonCode='Creating',(v:any)=>v.Configuration.StateReason='unexpected']){
    const bad=structuredClone(f);mutate(bad.retained.AdaptiveGatewayFoundationVersion);
    assert.throws(()=>composeAdaptiveBindingRelease(bad));
  }
});
test('launch renewal still rejects an inactive newly replaced operational version',async()=>{
  const s=bindingSimulator();await s.begin('controller-binding').run();await s.begin('launch-binding').run();
  for(const key of [...s.records.keys()])if(key.startsWith('launch-binding/'))s.records.delete(key);
  const renewal=s.begin('launch-binding',2600);s.state.fault='new-version-inactive';
  await assert.rejects(renewal.run());assert(!s.records.has('launch-binding/complete'));
});
test('capsule scope permits content-addressed reconciliation and exact conditional publication only',async()=>{
  const q={Bucket:`adaptive-rho-dev-artifacts-${bindingAccount}-us-east-1`,ExpectedBucketOwner:bindingAccount,
    Key:'adaptive-launch/v2-local/'+releaseHash('capsule').slice(7)+'.json',VersionId:'IMMUTABLE',ChecksumMode:'ENABLED'};
  assert.equal(adaptiveReleaseS3Scope(bindingAccount,'s3:get-object',q),'artifact');
  const {VersionId:_ignored,...unversioned}=q;assert.equal(adaptiveReleaseS3Scope(bindingAccount,'s3:get-object',unversioned),'artifact');
  for(const bad of [{...q,VersionId:'null'},{...q,Key:'arbitrary/private.json'},{...q,ExpectedBucketOwner:'111111111111'},{...q,Bucket:'foreign'}]){
    assert.throws(()=>adaptiveReleaseS3Scope(bindingAccount,'s3:get-object',bad));
    await assert.rejects(createAdaptiveReleaseAwsSession({account:bindingAccount,allowMutations:false})('s3:get-object',bad));}
  const put={Bucket:q.Bucket,ExpectedBucketOwner:q.ExpectedBucketOwner,Key:q.Key,Body:Buffer.from('{}'),ContentType:'application/json',ServerSideEncryption:'AES256',IfNoneMatch:'*'};
  assert.equal(adaptiveReleaseS3Scope(bindingAccount,'s3:put-object',put),'artifact');
  for(const bad of [{...put,IfNoneMatch:undefined},{...put,ServerSideEncryption:'aws:kms'},{...put,Key:'arbitrary/private.json'}])assert.throws(()=>adaptiveReleaseS3Scope(bindingAccount,'s3:put-object',bad));
  await assert.rejects(createAdaptiveReleaseAwsSession({account:bindingAccount,allowMutations:false})('s3:put-object',put),/not authorized/);
});
test('only an exact scoped S3 404 is a non-poisoning absence signal',()=>{
  assert.equal(adaptiveReleaseExpectedS3Absence('s3:get-object',{name:'NoSuchKey',$metadata:{httpStatusCode:404}}),true);
  assert.equal(adaptiveReleaseExpectedS3Absence('s3:get-object',{name:'NotFound',$metadata:{httpStatusCode:404}}),true);
  for(const error of [{name:'AccessDenied',$metadata:{httpStatusCode:403}},{name:'NoSuchKey',$metadata:{httpStatusCode:403}},
    {name:'InternalError',$metadata:{httpStatusCode:500}},{name:'NoSuchKey'}])
    assert.equal(adaptiveReleaseExpectedS3Absence('s3:get-object',error),false);
  assert.equal(adaptiveReleaseExpectedS3Absence('s3:put-object',{name:'NoSuchKey',$metadata:{httpStatusCode:404}}),false);
});
