import test from 'node:test';import assert from 'node:assert/strict';
import {observeLatestFunctions,observeQualifiedFunction,observeQualifiedWorkflow,observeRetainedVersions,observeTaskDefinitions} from '../scripts/support/adaptive-release-live-observer.js';
import {upstreamWorkflowProof} from '../scripts/support/scientific-upstream-release-ports.js';
const account='000000000000',fn='adaptive-rho-dev-test',base=`arn:aws:lambda:us-east-1:${account}:function:${fn}`,flow=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-test`;
function fixture(fault=''){
  const template={Resources:{Fn:{Type:'AWS::Lambda::Function',Properties:{FunctionName:fn}},Version:{Type:'AWS::Lambda::Version',Properties:{FunctionName:{Ref:'Fn'}}},
    Flow:{Type:'AWS::StepFunctions::StateMachine',Properties:{}},FlowVersion:{Type:'AWS::StepFunctions::StateMachineVersion',Properties:{StateMachineArn:{Ref:'Flow'}}},
    Task:{Type:'AWS::ECS::TaskDefinition',Properties:{}}}},inventory={Fn:{type:'AWS::Lambda::Function',physicalId:fn},Version:{type:'AWS::Lambda::Version',physicalId:base+':7'},
      Flow:{type:'AWS::StepFunctions::StateMachine',physicalId:flow},FlowVersion:{type:'AWS::StepFunctions::StateMachineVersion',physicalId:flow+':11'},
      Task:{type:'AWS::ECS::TaskDefinition',physicalId:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-test:13`}};
  const call=async(op:string,q:any)=>{if(op==='lambda:get-function')return {Configuration:{FunctionName:fn,FunctionArn:q.FunctionName===fn?base:q.FunctionName,Version:q.FunctionName===fn?'$LATEST':'7',State:'Active'},Code:{ResolvedImageUri:'repo@sha256:'+'a'.repeat(64)}};
    if(op==='lambda:get-function-concurrency')return {ReservedConcurrentExecutions:0};
    if(op==='stepfunctions:describe-state-machine')return {stateMachineArn:fault==='workflow'?flow+':12':q.stateMachineArn,definition:'{}',roleArn:`arn:aws:iam::${account}:role/test`,type:'STANDARD',status:'ACTIVE',revisionId:'r',loggingConfiguration:{},tracingConfiguration:{}};
    if(op==='ecs:describe-task-definition')return {taskDefinition:{taskDefinitionArn:fault==='task'?inventory.Task.physicalId+':99':q.taskDefinition,status:'ACTIVE'},tags:[]};throw Error(op);};
  return {template,inventory,call};
}
test('live observer resolves qualified/latest/workflow/task identities without predicting versions',async()=>{
  const f=fixture(),qualified=await observeQualifiedFunction(f.template,f.inventory,'Version',f.call),latest=await observeLatestFunctions(f.template,f.inventory,['Fn'],f.call),
    workflow=await observeQualifiedWorkflow(f.template,f.inventory,'FlowVersion',f.call),retained=await observeRetainedVersions(f.template,f.inventory,['FlowVersion','Version'],f.call),
    tasks=await observeTaskDefinitions(f.template,f.inventory,['Task'],f.call);
  assert.equal(qualified.function.Configuration.FunctionArn,base+':7');assert.equal(latest.Fn.Configuration.Version,'$LATEST');assert.equal(workflow.stateMachineArn,flow+':11');
  assert.deepEqual(Object.keys(retained),['FlowVersion','Version']);assert.equal(tasks.Task.taskDefinition.taskDefinitionArn,f.inventory.Task.physicalId);
  assert.deepEqual(upstreamWorkflowProof(retained.FlowVersion),retained.FlowVersion);
});
test('retained observer accepts only exact inactive Idle lifecycle while direct qualified observation stays Active-only',async()=>{
  const f=fixture(),idle=async(op:string,q:any)=>{const value:any=await f.call(op,q);if(op==='lambda:get-function'&&q.FunctionName===base+':7'){
    value.Configuration.State='Inactive';value.Configuration.StateReasonCode='Idle';value.Configuration.StateReason='The function is currently idle.';}return value;};
  const retained=await observeRetainedVersions(f.template,f.inventory,['Version'],idle);
  assert.equal(retained.Version.Configuration.State,'Inactive');
  await assert.rejects(observeQualifiedFunction(f.template,f.inventory,'Version',idle));
  for(const mutate of [(v:any)=>v.Configuration.State='Pending',(v:any)=>v.Configuration.State='Failed',
    (v:any)=>v.Configuration.StateReasonCode='Creating',(v:any)=>v.Configuration.StateReason='unexpected']){
    const bad=async(op:string,q:any)=>{const value=structuredClone(await idle(op,q));if(op==='lambda:get-function')mutate(value);return value;};
    await assert.rejects(observeRetainedVersions(f.template,f.inventory,['Version'],bad));
  }
});
test('workflow proof normalization is idempotent and rejects non-object definitions',()=>{
  const raw={stateMachineArn:flow+':11',definition:'{"StartAt":"Done","States":{"Done":{"Type":"Succeed"}}}',roleArn:`arn:aws:iam::${account}:role/test`,
    type:'STANDARD',status:'ACTIVE',revisionId:'revision',loggingConfiguration:{},tracingConfiguration:{}};
  const once=upstreamWorkflowProof(raw),twice=upstreamWorkflowProof(once);assert.deepEqual(twice,once);assert.notEqual(twice.definition,once.definition);
  for(const definition of [null,[],1,true])assert.throws(()=>upstreamWorkflowProof({...raw,definition}),/invalid workflow definition proof/);
});
for(const fault of ['workflow','task'])test('live observer rejects '+fault+' physical identity drift',async()=>{const f=fixture(fault);
  await assert.rejects(fault==='workflow'?observeQualifiedWorkflow(f.template,f.inventory,'FlowVersion',f.call):observeTaskDefinitions(f.template,f.inventory,['Task'],f.call));});
