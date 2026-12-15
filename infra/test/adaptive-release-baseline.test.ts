import test from 'node:test';import assert from 'node:assert/strict';
import {readAdaptiveReleaseBaseline} from '../scripts/support/adaptive-release-baseline.js';
const account='000000000000';
function fixture(fault=''){
  const calls:string[]=[];let templates=0;
  return {calls,call:async(op:string,input:Record<string,unknown>)=>{
    calls.push(op);const name=String(input.StackName);
    if(fault==='denied')throw Error('AccessDenied');
    if(op==='cloudformation:describe-stacks')return {Stacks:[{StackName:name,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${name}/id`,
      RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:'UPDATE_COMPLETE'}]};
    if(op==='cloudformation:get-template'){templates++;return {TemplateBody:{Resources:{Log:{Type:'AWS::Logs::LogGroup',Properties:{LogGroupName:fault==='drift'&&templates>2?'changed':'test'}}}}};}
    assert.equal(op,'cloudformation:list-stack-resources');
    return {StackResourceSummaries:fault==='missing'?[]:[{LogicalResourceId:'Log',ResourceType:'AWS::Logs::LogGroup',PhysicalResourceId:'test',ResourceStatus:'CREATE_COMPLETE'}],
      ...(fault==='pagination'?{NextToken:'same'}:{})};
  }};
}
test('real baseline reader covers both stacks but never invents permission or idle proof',async()=>{
  const f=fixture(),r=await readAdaptiveReleaseBaseline(f.call,account,()=>1000);
  assert.equal(r.calls,10);assert.equal(Object.keys(r.stacks).length,2);
  assert.equal(r.permissionsVerified,false);assert.equal(r.quiescenceVerified,false);
});
for(const fault of ['denied','missing','pagination','drift'])test('baseline rejects '+fault,async()=>{
  const f=fixture(fault);await assert.rejects(readAdaptiveReleaseBaseline(f.call,account,()=>1000));
  if(fault==='denied')assert.equal(f.calls.length,1);
});
