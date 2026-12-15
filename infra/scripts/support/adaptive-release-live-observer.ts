/** Bounded read-only collectors shared by production phase materializers.
 * They resolve physical IDs from the current CloudFormation inventory and
 * never predict Lambda/Step Functions versions or ECS revisions. */
import assert from 'node:assert/strict';
import type {ReleaseAwsCall,ReleaseInventory} from './adaptive-release-cfn-transport.js';
import {upstreamFunctionProof,upstreamWorkflowProof,type FunctionObservation} from './scientific-upstream-release-ports.js';

function resource(template:any,inventory:ReleaseInventory,id:string,type:string){
  const value=template?.Resources?.[id],physical=inventory[id];assert(value&&physical,`missing live resource ${id}`);
  assert.equal(value.Type,type);assert.equal(physical.type,type);assert.equal(typeof physical.physicalId,'string');assert(physical.physicalId.length>0);return {value,physical};
}
export async function observeQualifiedFunction(template:any,inventory:ReleaseInventory,versionId:string,call:ReleaseAwsCall,allowIdleRetained=false):Promise<FunctionObservation>{
  const {value,physical}=resource(template,inventory,versionId,'AWS::Lambda::Version'),ref=value.Properties?.FunctionName?.Ref;
  assert.equal(typeof ref,'string');const fn=resource(template,inventory,ref,'AWS::Lambda::Function'),actual=await call('lambda:get-function',{FunctionName:physical.physicalId});
  assert.equal(actual.Configuration?.FunctionArn,physical.physicalId);const state=actual.Configuration?.State;
  if(allowIdleRetained&&state==='Inactive'){
    assert.equal(actual.Configuration?.StateReasonCode,'Idle');
    assert.equal(actual.Configuration?.StateReason,'The function is currently idle.');
  }else assert.equal(state,'Active');
  const concurrency=await call('lambda:get-function-concurrency',{FunctionName:fn.physical.physicalId});
  return {function:upstreamFunctionProof(actual),concurrency};
}
export async function observeQualifiedWorkflow(template:any,inventory:ReleaseInventory,versionId:string,call:ReleaseAwsCall){
  const {value,physical}=resource(template,inventory,versionId,'AWS::StepFunctions::StateMachineVersion'),ref=value.Properties?.StateMachineArn?.Ref;
  assert.equal(typeof ref,'string');resource(template,inventory,ref,'AWS::StepFunctions::StateMachine');
  const actual=await call('stepfunctions:describe-state-machine',{stateMachineArn:physical.physicalId});
  assert.equal(actual.stateMachineArn,physical.physicalId);assert.equal(actual.status,'ACTIVE');return upstreamWorkflowProof(actual);
}
export async function observeRetainedVersions(template:any,inventory:ReleaseInventory,ids:readonly string[],call:ReleaseAwsCall){
  assert.equal(new Set(ids).size,ids.length);const out:Record<string,any>={};
  for(const id of [...ids].sort()){const type=template?.Resources?.[id]?.Type;
    if(type==='AWS::Lambda::Version')out[id]=(await observeQualifiedFunction(template,inventory,id,call,true)).function;
    else if(type==='AWS::StepFunctions::StateMachineVersion')out[id]=await observeQualifiedWorkflow(template,inventory,id,call);
    else throw Error('retained resource is not an immutable version: '+id);
  }return out;
}
export async function observeLatestFunctions(template:any,inventory:ReleaseInventory,ids:readonly string[],call:ReleaseAwsCall){
  assert.equal(new Set(ids).size,ids.length);const out:Record<string,any>={};
  for(const id of [...ids].sort()){const {value,physical}=resource(template,inventory,id,'AWS::Lambda::Function'),actual=await call('lambda:get-function',{FunctionName:physical.physicalId});
    assert.equal(actual.Configuration?.FunctionName,value.Properties.FunctionName);assert.equal(actual.Configuration?.Version,'$LATEST');out[id]=upstreamFunctionProof(actual);}
  return out;
}
export async function observeTaskDefinitions(template:any,inventory:ReleaseInventory,ids:readonly string[],call:ReleaseAwsCall){
  assert.equal(new Set(ids).size,ids.length);const out:Record<string,any>={};
  for(const id of [...ids].sort()){const {physical}=resource(template,inventory,id,'AWS::ECS::TaskDefinition'),actual=await call('ecs:describe-task-definition',{taskDefinition:physical.physicalId,include:['TAGS']});
    assert.equal(actual.taskDefinition?.taskDefinitionArn,physical.physicalId);assert.equal(actual.taskDefinition?.status,'ACTIVE');out[id]=actual;}
  return out;
}
