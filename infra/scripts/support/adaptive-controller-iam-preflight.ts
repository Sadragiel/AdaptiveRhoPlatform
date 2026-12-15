import assert from 'node:assert/strict';
import {adaptiveControllerAccessStatement} from '../../lib/adaptive-operational-iam.js';

type ReadAws = (args:string[]) => Promise<any>;

/** Verify the one exact statement, then test both actions as Step Functions
 * evaluates them. A live preflight evaluates the entire launch role. */
export async function simulateAdaptiveControllerIam(
 read:ReadAws,account:string,versionArn:string,document:any,otherInlineDocuments:any[]=[],
){
 const expected=adaptiveControllerAccessStatement(account,versionArn);
 const matches=document.Statement.filter((row:any)=>row.Sid===expected.Sid);
 assert.deepEqual(matches,[expected],'adaptive launch controller policy differs from the exact version binding');
 const [qualifier]=expected.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'];
 const resource=expected.Resource;
 const source=['simulate-custom-policy','--policy-input-list',...[document,...otherInlineDocuments].map(policy=>JSON.stringify(policy))];
 const cases=[
  {name:'exact version',resource,qualifier,region:'us-east-1',allowed:true},
  {name:'missing qualifier',resource,qualifier:undefined,region:'us-east-1',allowed:false},
  {name:'different version',resource,qualifier:qualifier==='1'?'2':'1',region:'us-east-1',allowed:false},
  {name:'alias',resource,qualifier:'PROD',region:'us-east-1',allowed:false},
  {name:'different workflow',resource:resource+'-other',qualifier,region:'us-east-1',allowed:false},
  {name:'different region',resource,qualifier,region:'us-west-2',allowed:false},
 ];
 const results=[];
 for(const entry of cases){
  const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:[entry.region],ContextKeyType:'string'}];
  if(entry.qualifier!==undefined)context.push({ContextKeyName:'states:StateMachineQualifier',ContextKeyValues:[entry.qualifier],ContextKeyType:'stringList'});
  const result=await read(['iam',...source,'--action-names',...expected.Action,'--resource-arns',entry.resource,'--context-entries',JSON.stringify(context)]);
  assert(!result.IsTruncated,'adaptive controller IAM simulation was paginated');
  const evaluations=result.EvaluationResults;
  assert.equal(evaluations.length,expected.Action.length,entry.name);
  assert.deepEqual(evaluations.map((row:any)=>row.EvalActionName).sort(),expected.Action.slice().sort(),entry.name);
  for(const row of evaluations){
   assert.equal(row.EvalResourceName,entry.resource,entry.name);
   if(entry.allowed){
    assert.equal(row.EvalDecision,'allowed',`${entry.name}: ${row.EvalActionName}`);
    assert(!row.MissingContextValues?.length,entry.name);
   }else assert(['explicitDeny','implicitDeny'].includes(row.EvalDecision),`${entry.name}: ${row.EvalActionName}`);
  }
  results.push({test:entry.name,decisions:Object.fromEntries(evaluations.map((row:any)=>[row.EvalActionName,row.EvalDecision]))});
 }
 return results;
}

export async function preflightAdaptiveControllerIam(read:ReadAws,account:string,versionArn:string){
 const name='adaptive-rho-dev-adaptive-launch',scope=['--role-name',name];
 const {Role}=await read(['iam','get-role',...scope]);
 assert.equal(Role.Arn,`arn:aws:iam::${account}:role/${name}`);
 assert.equal(Role.PermissionsBoundary,undefined,'adaptive launch permissions boundary changed');
 assert.deepEqual(Role.AssumeRolePolicyDocument,{Version:'2012-10-17',Statement:[
  {Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'},
 ]});
 const inline=await read(['iam','list-role-policies',...scope]);
 assert(!inline.IsTruncated&&!inline.Marker);
 assert.deepEqual([...inline.PolicyNames].sort(),['AdaptiveConfiguredHostLogsOnly','BoundedAdaptiveRuntime']);
 const attached=await read(['iam','list-attached-role-policies',...scope]);
 assert(!attached.IsTruncated&&!attached.Marker);
 assert.deepEqual(attached.AttachedPolicies,[],'adaptive launch managed policies changed');
 const docs=await Promise.all(['BoundedAdaptiveRuntime','AdaptiveConfiguredHostLogsOnly'].map(async policy=>{
  const result=await read(['iam','get-role-policy',...scope,'--policy-name',policy]);
  assert.equal(result.RoleName,name);assert.equal(result.PolicyName,policy);
  assert.equal(result.PolicyDocument?.Version,'2012-10-17');assert(Array.isArray(result.PolicyDocument.Statement));
  return result.PolicyDocument;
 }));
 return simulateAdaptiveControllerIam(read,account,versionArn,docs[0],docs.slice(1));
}
