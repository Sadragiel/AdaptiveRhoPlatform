import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveConfiguredHostIds} from '../lib/adaptive-host-release-template.js';
import {reviewAdaptiveHostReleaseChangeSet,inspectAdaptiveHostReleaseManifest} from '../lib/adaptive-host-release.js';
function fixture(){
 const type=(id:string)=>id.endsWith('Version')?'AWS::Lambda::Version':id.endsWith('Function')?'AWS::Lambda::Function':id.endsWith('Role')?'AWS::IAM::Role':'AWS::Logs::LogGroup',
  ids=[...adaptiveConfiguredHostIds,'AdaptiveGatewayFunction'],target={Resources:Object.fromEntries(ids.map(id=>[id,{Type:type(id)}]))},
  changeSet={Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:ids.map(id=>({ResourceChange:{LogicalResourceId:id,ResourceType:type(id),
   Action:id==='AdaptiveGatewayFunction'?'Modify':'Add',Replacement:'False',...(id==='AdaptiveGatewayFunction'?{Scope:['Properties'],
    Details:['Code','Environment'].map(Name=>({Target:{Attribute:'Properties',Name,RequiresRecreation:'Never'}}))}:{})}}))};
 return{target,changeSet};
}
test('only 13 additions and gateway Code/Environment modification pass review, not authorization',()=>{
 const t=fixture(),r=reviewAdaptiveHostReleaseChangeSet(t.changeSet,t.target);assert.equal(r.changes.length,14);assert.equal(r.executeAuthorized,false);assert.equal(r.launchAuthorized,false);
});
for(const kind of ['extra','missing','remove','replace','concurrency','role','tag','emptyDetails','notReady','pagination','nested'])test('configured-host change set rejects '+kind,()=>{
 const t=fixture(),cs:any=t.changeSet,g=cs.Changes.at(-1).ResourceChange;
 if(kind==='extra')cs.Changes.push({ResourceChange:{LogicalResourceId:'Other',Action:'Add'}});
 if(kind==='missing')cs.Changes.pop();if(kind==='remove')g.Action='Remove';if(kind==='replace')g.Replacement='Conditional';
 if(kind==='concurrency')g.Details[0].Target.Name='ReservedConcurrentExecutions';if(kind==='role')g.Details[0].Target.Name='Role';
 if(kind==='tag')g.Scope=['Tags'];if(kind==='emptyDetails')g.Details=[];if(kind==='notReady')cs.Status='CREATE_IN_PROGRESS';
 if(kind==='pagination')cs.NextToken='more';if(kind==='nested')cs.IncludeNestedStacks=true;
 assert.throws(()=>reviewAdaptiveHostReleaseChangeSet(cs,t.target));
});
test('manifest verifier rejects a fabricated OCI index or substituted platform',()=>{
 assert.throws(()=>inspectAdaptiveHostReleaseManifest('{}','{}'));
});

test('PREPARE scope still rejects the observed URL-to-task conditional replacement chain',()=>{
 const t=fixture(),cs:any=t.changeSet;
 for(const [id,type,property,cause] of [
  ['AdaptiveGatewayUrl','AWS::Lambda::Url','TargetFunctionArn','AdaptiveGatewayFunction.Arn'],
  ['AdaptiveWorkerTask','AWS::ECS::TaskDefinition','ContainerDefinitions','AdaptiveGatewayUrl.FunctionUrl']]){
  cs.Changes.push({ResourceChange:{LogicalResourceId:id,ResourceType:type,Action:'Modify',Replacement:'Conditional',Scope:['Properties'],
   Details:[{Target:{Attribute:'Properties',Name:property,RequiresRecreation:'Always'},Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:cause}]}});
 }
 assert.equal(cs.Changes.length,16);
 assert.throws(()=>reviewAdaptiveHostReleaseChangeSet(cs,t.target));
});
