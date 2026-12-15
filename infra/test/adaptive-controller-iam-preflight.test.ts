import assert from 'node:assert/strict';
import test from 'node:test';
import {adaptiveControllerAccessStatement} from '../lib/adaptive-operational-iam.js';
import {preflightAdaptiveControllerIam,simulateAdaptiveControllerIam} from '../scripts/support/adaptive-controller-iam-preflight.js';

const account='000000000000';
const resource=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-adaptive-controller`;
const versionArn=resource+':53';
const actions=['states:DescribeStateMachine','states:StartExecution'];
const document={Version:'2012-10-17',Statement:[adaptiveControllerAccessStatement(account,versionArn)]};
const roleName='adaptive-rho-dev-adaptive-launch';
const logs={Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'logs:PutLogEvents',Resource:'log-arn'}]};
const trust={Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]};
const launchRole={Arn:`arn:aws:iam::${account}:role/${roleName}`,AssumeRolePolicyDocument:trust};

test('live gate evaluates both actions against the base ARN and exercises each rejection',async()=>{
 const cases=[
  [resource,'53','us-east-1'],
  [resource,undefined,'us-east-1'],
  [resource,'1','us-east-1'],
  [resource,'PROD','us-east-1'],
  [resource+'-other','53','us-east-1'],
  [resource,'53','us-west-2'],
 ];
 let calls=0;
 const read=async(args:string[])=>{
  if(args[1]==='get-role')return {Role:launchRole};
  if(args[1]==='list-role-policies')return {PolicyNames:['AdaptiveConfiguredHostLogsOnly','BoundedAdaptiveRuntime']};
  if(args[1]==='list-attached-role-policies')return {AttachedPolicies:[]};
  if(args[1]==='get-role-policy'){
   assert.deepEqual(args.slice(0,5),['iam','get-role-policy','--role-name',roleName,'--policy-name']);
   return {RoleName:roleName,PolicyName:args[5],PolicyDocument:args[5]==='BoundedAdaptiveRuntime'?document:logs};
  }
  const [arn,qualifier,region]=cases[calls];
  assert.deepEqual(args.slice(0,8),['iam','simulate-custom-policy','--policy-input-list',
   JSON.stringify(document),JSON.stringify(logs),'--action-names',...actions]);
  assert.deepEqual(args.slice(8,11),['--resource-arns',arn,'--context-entries']);
  const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:[region],ContextKeyType:'string'}];
  if(qualifier)context.push({ContextKeyName:'states:StateMachineQualifier',ContextKeyValues:[qualifier],ContextKeyType:'stringList'});
  assert.deepEqual(JSON.parse(args[11]),context);
  const EvalDecision=calls++===0?'allowed':'implicitDeny';
  return {EvaluationResults:actions.map(EvalActionName=>({EvalActionName,EvalResourceName:arn,EvalDecision}))};
 };
 assert.equal((await preflightAdaptiveControllerIam(read,account,versionArn)).length,cases.length);
 assert.equal(calls,cases.length);
});

test('live document simulation fails closed when the role has an extra policy or boundary',async()=>{
 for(const drift of ['boundary','attached','inline']){
  const read=async(args:string[])=>{
   if(args[1]==='get-role')return {Role:drift==='boundary'?{...launchRole,PermissionsBoundary:{PermissionsBoundaryArn:'unexpected'}}:launchRole};
   if(args[1]==='list-role-policies')return {PolicyNames:drift==='inline'?['unexpected']:['BoundedAdaptiveRuntime','AdaptiveConfiguredHostLogsOnly']};
   if(args[1]==='list-attached-role-policies')return {AttachedPolicies:drift==='attached'?[{PolicyArn:'unexpected'}]:[]};
   assert.fail('must not simulate an incompletely described role');
  };
  await assert.rejects(preflightAdaptiveControllerIam(read,account,versionArn));
 }
});

test('preflight stops on the old signed version ARN policy before requesting a simulation',async()=>{
 const old=structuredClone(document);
 old.Statement[0].Resource=versionArn;
 await assert.rejects(simulateAdaptiveControllerIam(async()=>assert.fail('unexpected simulation'),account,versionArn,old),
  /differs from the exact version binding/);
});

test('preflight requires both allowed evaluations and rejects a broad permission on the base workflow',async()=>{
 for(const mode of ['duplicate action','overbroad'] as const){
  const read=async(args:string[])=>{
   const arn=args[args.indexOf('--resource-arns')+1];
   const resultActions=mode==='duplicate action'?[actions[0],actions[0]]:actions;
   return {EvaluationResults:resultActions.map(EvalActionName=>({EvalActionName,EvalResourceName:arn,EvalDecision:'allowed'}))};
  };
  await assert.rejects(simulateAdaptiveControllerIam(read,account,versionArn,document),
   mode==='duplicate action'?/exact version/:/missing qualifier/);
 }
});
