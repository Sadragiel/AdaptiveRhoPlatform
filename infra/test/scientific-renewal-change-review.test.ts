import {test} from 'node:test';import assert from 'node:assert/strict';
import {reviewRenewalChangeSet as review} from '../lib/scientific-renewal-change-review.js';
const before={Resources:{Role:{Type:'AWS::IAM::Role'},Task:{Type:'AWS::ECS::TaskDefinition'},Version:{Type:'AWS::StepFunctions::StateMachineVersion'}}};
const after={Resources:{...before.Resources,Version:{...before.Resources.Version,UpdateReplacePolicy:'Retain',DeletionPolicy:'Retain'},New:{Type:'AWS::Lambda::Version'}}};
const scope={added:['New'],modified:['Role'],retained:['Version']};
const response=()=>({Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:[
 {ResourceChange:{LogicalResourceId:'Role',ResourceType:'AWS::IAM::Role',Action:'Modify',Replacement:'False'}},
 {ResourceChange:{LogicalResourceId:'Version',ResourceType:'AWS::StepFunctions::StateMachineVersion',Action:'Modify',Replacement:'True'}},
 {ResourceChange:{LogicalResourceId:'New',ResourceType:'AWS::Lambda::Version',Action:'Add'}}] as any[]});
test('only reviewed changes and retained stateless replacements accepted',()=>assert.equal(review(before,after,scope,response()).length,3));
test('missing, duplicate, remove, unknown, and replacement changes rejected',()=>{
 for(const mutate of [(r:any)=>r.Changes.pop(),(r:any)=>r.Changes.push(r.Changes[0]),(r:any)=>r.Changes[0].ResourceChange.Action='Remove',(r:any)=>r.Changes[0].ResourceChange.LogicalResourceId='Other',(r:any)=>r.Changes[0].ResourceChange.Replacement='Conditional']){
  const r=response();mutate(r);assert.throws(()=>review(before,after,scope,r));
 }
});
test('dependent task requires unchanged resolved values and Never recreation',()=>{
 const r=response(),c:any={LogicalResourceId:'Task',ResourceType:'AWS::ECS::TaskDefinition',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{ChangeSource:'ResourceReference',CausingEntity:'Role.Arn',Target:{Name:'TaskRoleArn',RequiresRecreation:'Never'}}],BeforeContext:'{"Properties":{"TaskRoleArn":"same"}}',AfterContext:'{"Properties":{"TaskRoleArn":"same"}}'};
 r.Changes.push({ResourceChange:c});assert.equal(review(before,after,scope,r,true).length,4);
 c.AfterContext='{"Properties":{"TaskRoleArn":"different"}}';assert.throws(()=>review(before,after,scope,r,true));
 c.AfterContext=c.BeforeContext;c.Details[0].Target.RequiresRecreation='Conditionally';assert.throws(()=>review(before,after,scope,r,true));
});
test('observed AWS Dynamic TaskRoleArn/Always recreation fails closed even with unchanged source',()=>{
 const r=response();r.Changes.push({ResourceChange:{LogicalResourceId:'Task',ResourceType:'AWS::ECS::TaskDefinition',Action:'Modify',Replacement:'Conditional',Scope:['Properties'],Details:[{ChangeSource:'ResourceAttribute',Evaluation:'Dynamic',CausingEntity:'Role.Arn',Target:{Attribute:'Properties',Name:'TaskRoleArn',RequiresRecreation:'Always'}}]}});
 assert.throws(()=>review(before,after,scope,r),/unexpected replacement: Task/);
});
