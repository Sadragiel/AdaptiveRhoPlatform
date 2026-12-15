/** Fail-closed review of the approved renewal CloudFormation change-set scope. */
import assert from 'node:assert/strict';
export function reviewRenewalChangeSet(before:any,after:any,scope:{added:string[];modified:string[];retained:string[]},description:any,detailed=false){
 assert.equal(description.Status,'CREATE_COMPLETE');assert.equal(description.ExecutionStatus,'AVAILABLE');assert(!description.NextToken);
 const required=new Set([...scope.added,...scope.modified,...scope.retained]),seen=new Set<string>();
 const changes=description.Changes.map((c:any)=>c.ResourceChange);
 for(const c of changes){
  const id=c.LogicalResourceId;assert(!seen.has(id),'duplicate change');seen.add(id);assert(after.Resources[id],'unknown resource');
  assert.equal(c.ResourceType,after.Resources[id].Type);assert.equal(c.Action,scope.added.includes(id)?'Add':'Modify');
  if(scope.retained.includes(id)){
   assert.equal(c.ResourceType,'AWS::StepFunctions::StateMachineVersion');assert(['True','Conditional'].includes(c.Replacement));
   assert.equal(after.Resources[id].UpdateReplacePolicy,'Retain');assert.equal(after.Resources[id].DeletionPolicy,'Retain');
  }else if(c.Action==='Modify')assert.equal(c.Replacement,'False','unexpected replacement: '+id);
  if(!required.has(id)){
   // IAM policy updates can cause a reference-only task update. It is allowed
   // only when source AND resolved values stay equal and no revision is replaced.
   assert.equal(c.ResourceType,'AWS::ECS::TaskDefinition','unexpected dependent resource: '+id);
   assert.deepEqual(before.Resources[id],after.Resources[id]);assert.deepEqual(c.Scope,['Properties']);
   assert(c.Details?.length);
   for(const d of c.Details){assert.equal(d.ChangeSource,'ResourceReference');assert(['TaskRoleArn','ExecutionRoleArn'].includes(d.Target?.Name));
    const cause=d.CausingEntity?.split('.')[0];assert(scope.modified.includes(cause));assert.equal(after.Resources[cause]?.Type,'AWS::IAM::Role');assert.equal(d.Target.RequiresRecreation,'Never');}
   if(detailed){assert(c.BeforeContext&&c.AfterContext,'resolved dependency context required');assert.deepEqual(JSON.parse(c.BeforeContext),JSON.parse(c.AfterContext),'dependent resolved values changed');}
  }
 }
 for(const id of required)assert(seen.has(id),'missing expected change: '+id);
 return changes;
}
