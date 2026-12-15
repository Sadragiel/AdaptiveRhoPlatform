import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {reviewAdaptiveRetainedViews} from '../lib/adaptive-host-retained-review.js';
const root=resolve(__dirname,'../../artifacts/step14b'),load=(p:string)=>JSON.parse(readFileSync(resolve(root,p),'utf8'));
function fixture(){
 const folder='adaptive-host-change-views-ade1b497-9ca0-43af-8736-101066e7c84d',s=load(folder+'/standard.json'),d=load(folder+'/detailed.json'),
  t=load('adaptive-host-release-20260917/template.redacted.json');
 t.Resources.AdaptiveGatewayUrl.DeletionPolicy='Retain';t.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy='Retain';
 const u=s.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveGatewayUrl').ResourceChange;
 for(const a of ['DeletionPolicy','UpdateReplacePolicy']){u.Scope.push(a);u.Details.push({Target:{Attribute:a,AfterValue:'Retain',RequiresRecreation:'Never'},Evaluation:'Static',ChangeSource:'DirectModification'});}
 d.Changes.push({Type:'Resource',ResourceChange:{...structuredClone(u),Replacement:'False',Scope:['DeletionPolicy','UpdateReplacePolicy'],Details:u.Details.slice(1)}});
 return{s,d,t};
}
test('retained scope accepts only reviewed dependency effects plus two retention attributes',()=>{
 const {s,d,t}=fixture(),r=reviewAdaptiveRetainedViews(s,d,t);assert.equal(r.uniqueResourceIds.length,18);assert.equal(r.launchAuthorized,false);
});
for(const kind of ['identity','extra','remove','replace','urlAuth','urlCause','taskCause','workflowRole','gatewayConcurrency','retention','duplicate','pagination','notReady'])test('retained review rejects '+kind,()=>{
 const {s,d,t}=fixture(),url=s.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId==='AdaptiveGatewayUrl').ResourceChange,
  task=s.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId==='AdaptiveWorkerTask').ResourceChange;
 if(kind==='identity')d.ChangeSetId='other';if(kind==='extra')s.Changes.push({ResourceChange:{LogicalResourceId:'Other'}});
 if(kind==='remove')task.Action='Remove';if(kind==='replace')url.Replacement='True';if(kind==='urlAuth')url.Details[0].Target.Name='AuthType';
 if(kind==='urlCause')url.Details[0].CausingEntity='Other.Arn';if(kind==='taskCause')task.Details[0].CausingEntity='Other.Url';
 if(kind==='workflowRole')d.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId==='ScientificV2LaunchWorkflow').ResourceChange.Details[0].Target.Name='RoleArn';
 if(kind==='gatewayConcurrency')s.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId==='AdaptiveGatewayFunction').ResourceChange.Details[0].Target.Name='ReservedConcurrentExecutions';
 if(kind==='retention')delete t.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy;if(kind==='duplicate')s.Changes.push(s.Changes[0]);
 if(kind==='pagination')d.NextToken='more';if(kind==='notReady')s.ExecutionStatus='EXECUTE_COMPLETE';
 assert.throws(()=>reviewAdaptiveRetainedViews(s,d,t));
});
