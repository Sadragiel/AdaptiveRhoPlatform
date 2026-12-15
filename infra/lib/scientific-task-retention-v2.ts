import assert from 'node:assert/strict';
import {reviewRenewalChangeSet} from './scientific-renewal-change-review.js';
export const renewalTaskIds=['Generation','Evaluation','Training','Selection','Execution','Reduction'].map(s=>'ScientificV2'+s+'Task');
/** Only lifecycle metadata; never rewrite task Properties or the launch plan. */
export function retainRenewalTasks(template:any){
 const next=structuredClone(template);
 for(const id of renewalTaskIds){const t=next.Resources[id];assert.equal(t.Type,'AWS::ECS::TaskDefinition');
  assert(!t.DeletionPolicy&&!t.UpdateReplacePolicy,'unexpected retention baseline');t.DeletionPolicy='Retain';t.UpdateReplacePolicy='Retain';}
 return next;
}
/** Separate explicit extension. The original no-task-replacement guard remains intact. */
export function reviewRetainedRenewalChanges(before:any,after:any,scope:any,description:any,detailed=false){
 assert.equal(description.Status,'CREATE_COMPLETE');assert.equal(description.ExecutionStatus,'AVAILABLE');assert(!description.NextToken);
 assert.deepEqual([...scope.retainedTasks].sort(),[...renewalTaskIds].sort());
 const taskChanges=description.Changes.filter((c:any)=>renewalTaskIds.includes(c.ResourceChange.LogicalResourceId));
 const ids=taskChanges.map((c:any)=>c.ResourceChange.LogicalResourceId);assert.equal(new Set(ids).size,ids.length);
 for(const id of renewalTaskIds){assert.deepEqual(before.Resources[id].Properties,after.Resources[id].Properties);assert.equal(after.Resources[id].DeletionPolicy,'Retain');assert.equal(after.Resources[id].UpdateReplacePolicy,'Retain');}
 for(const {ResourceChange:c}of taskChanges){const id=c.LogicalResourceId,role=id.replace(/Task$/,'Role');
  assert.equal(c.Action,'Modify');assert.equal(c.ResourceType,'AWS::ECS::TaskDefinition');assert(['False','Conditional'].includes(c.Replacement),'definite task replacement is not approved');
  assert(c.Scope.every((s:string)=>['Properties','DeletionPolicy','UpdateReplacePolicy'].includes(s)));
  const details=c.Details??[];
  for(const d of details){
   if(['DeletionPolicy','UpdateReplacePolicy'].includes(d.Target?.Attribute)){assert.equal(d.ChangeSource,'DirectModification');continue;}
   assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target.Name,'TaskRoleArn');assert.equal(d.Target.RequiresRecreation,'Always');
   assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,role+'.Arn');
   assert.equal(after.Resources[role].Type,'AWS::IAM::Role');assert(scope.modified.includes(role));
  }
  if(c.Replacement==='Conditional')assert(details.some((d:any)=>d.Target?.Name==='TaskRoleArn'));
  if(detailed&&c.BeforeContext&&c.AfterContext){
   const a=JSON.parse(c.BeforeContext),b=JSON.parse(c.AfterContext);
   // Rich previews can omit unresolved values. Any resolved non-role property
   // difference must still fail; actual ARN/config equality is checked separately.
   if(a.Properties&&b.Properties){const {TaskRoleArn:ar,...ap}=a.Properties,{TaskRoleArn:br,...bp}=b.Properties;assert.deepEqual(ap,bp);if(ar&&br)assert.deepEqual(ar,br);}
  }
 }
 // AWS's property-value view suppresses implicit revision dependencies and
 // reports a metadata-only Retain change as Replacement=False. The normal
 // view remains mandatory and must contain all three version dependencies.
 if(detailed)for(const {ResourceChange:c}of description.Changes.filter((c:any)=>scope.retained.includes(c.ResourceChange.LogicalResourceId))){
  const id=c.LogicalResourceId;assert.equal(c.ResourceType,'AWS::StepFunctions::StateMachineVersion');assert.equal(c.Action,'Modify');assert.equal(c.Replacement,'False');
  assert(c.Scope.length&&c.Scope.every((s:string)=>['DeletionPolicy','UpdateReplacePolicy'].includes(s)));
  for(const d of c.Details){assert(['DeletionPolicy','UpdateReplacePolicy'].includes(d.Target.Attribute));assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.Target.AfterValue,'Retain');assert.equal(d.Target.RequiresRecreation,'Never');}
  assert.deepEqual(before.Resources[id].Properties,after.Resources[id].Properties);assert.equal(after.Resources[id].DeletionPolicy,'Retain');assert.equal(after.Resources[id].UpdateReplacePolicy,'Retain');
 }
 const excluded=[...renewalTaskIds,...(detailed?scope.retained:[])];
 const filtered={...description,Changes:description.Changes.filter((c:any)=>!excluded.includes(c.ResourceChange.LogicalResourceId))};
 reviewRenewalChangeSet(before,after,{...scope,modified:scope.modified.filter((id:string)=>!excluded.includes(id)),retained:detailed?[]:scope.retained},filtered,detailed);
 return description.Changes.map((c:any)=>c.ResourceChange);
}
export function taskRuntimeConfiguration(t:any){const {taskDefinitionArn,revision,status,registeredAt,registeredBy,deregisteredAt,...config}=t;return config;}
export function resolveRenewalValue(v:any,template:any,resources:any[],account:string):any{
 if(Array.isArray(v))return v.map(x=>resolveRenewalValue(x,template,resources,account));
 if(v&&typeof v==='object'){
  const resource=(id:string)=>{const r=resources.find(x=>x.LogicalResourceId===id);assert(r,'unknown logical resource '+id);return r;};
  if(v.Ref){return resource(v.Ref).PhysicalResourceId;}
  if(v['Fn::GetAtt']){const [id,attr]=v['Fn::GetAtt'];assert.equal(attr,'Arn');const r=resource(id);if(r.ResourceType==='AWS::IAM::Role')return `arn:aws:iam::${account}:role/${r.PhysicalResourceId}`;if(r.ResourceType==='AWS::Lambda::Function')return `arn:aws:lambda:us-east-1:${account}:function:${r.PhysicalResourceId}`;if(r.ResourceType==='AWS::SQS::Queue')return `arn:aws:sqs:us-east-1:${account}:${r.PhysicalResourceId.split('/').at(-1)}`;throw Error('unsupported ARN '+id);}
  if(v['Fn::Join'])return v['Fn::Join'][1].map((x:any)=>resolveRenewalValue(x,template,resources,account)).join(v['Fn::Join'][0]);
  return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,resolveRenewalValue(x,template,resources,account)]));
 }return v;
}
export function assertTaskTemplateSubset(expected:any,actual:any,path='task'){
 if(Array.isArray(expected)){assert(Array.isArray(actual),path);assert.equal(actual.length,expected.length,path);expected.forEach((v,n)=>assertTaskTemplateSubset(v,actual[n],path+'/'+n));return;}
 if(expected&&typeof expected==='object'){for(const [key,v]of Object.entries(expected)){const k=key[0].toLowerCase()+key.slice(1);assertTaskTemplateSubset(v,actual?.[k],path+'/'+k);}return;}
 assert.deepEqual(actual,expected,path);
}
