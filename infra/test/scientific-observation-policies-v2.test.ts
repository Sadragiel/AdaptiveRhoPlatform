import {test} from 'node:test';import assert from 'node:assert/strict';
import {scientificObservationPoliciesV2,scientificObservationFoundationV2} from '../lib/scientific-observation-policies-v2.js';
import type {DispatcherPinsV2} from '../lib/scientific-dispatcher-host-v2.js';
import {scientificObservationResourcesV2,addScientificObservationResourcesV2} from '../lib/scientific-observation-resources-v2.js';
const a='000000000000',h='sha256:'+'a'.repeat(64);
const pins:DispatcherPinsV2={dispatcherArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-dispatcher:1`,observer:{account:a,campaignId:'v2-policy',configurationHash:h,scopeHash:h,
 pin:{functionArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-validator:1`,codeHash:h},availableMicroUsd:200000,
 observerPlan:{functionArn:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-observer:1`,workflowVersionArn:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-observer:1`,memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25}}};
test('runtime policies cannot write grants, launch compute, delete messages or invoke Lambda directly',()=>{
 const p=scientificObservationPoliciesV2(pins);
 for(const policy of [p.dispatcher,p.observer]){
  const write=policy.Statement.find(s=>s.Action.includes('dynamodb:PutItem'));
  assert.deepEqual(write.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],['SCIENTIFIC_CAMPAIGN#v2-policy']);
  assert.equal(write.Condition.Null['dynamodb:LeadingKeys'],'false');
  for(const s of policy.Statement){assert.notEqual(s.Resource,'*');assert.ok(s.Action.every((action:string)=>!action.includes('*')));
   assert.ok(!s.Action.some((action:string)=>['ecs:RunTask','iam:PassRole','lambda:InvokeFunction','sqs:DeleteMessage','states:RedriveExecution'].includes(action)));}
 }
 assert.equal(p.dispatcher.Statement.find(s=>s.Action.includes('sqs:SendMessage')).Resource.length,6);
 assert.equal(p.observer.Statement.find(s=>s.Action.includes('s3:GetObjectVersion')).Resource.length,6);
 assert.deepEqual(p.observerWorkflow.Statement[0].Resource,pins.observer.observerPlan.functionArn);
 assert.deepEqual(p.parentDispatcherInvoke.Statement[0].Resource,pins.dispatcherArn);
 for(const [policy,kind]of [[p.dispatcher,'observer'],[p.observer,'finalizer-companion']] as const){
  const s=policy.Statement.find(s=>s.Action.includes('states:StartExecution'))!;
  assert.equal(s.Resource,`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-${kind}`);
  assert.deepEqual(s.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'],['1']);
 }
});
test('foundation defines only three new roles and two retained log groups, no invocation trigger',()=>{
 const before=JSON.stringify(pins),r=scientificObservationFoundationV2(pins);
 assert.equal(JSON.stringify(pins),before);assert.equal(Object.keys(r).length,5);
 assert.equal(Object.values(r).filter(x=>x.Type==='AWS::IAM::Role').length,3);
 for(const x of Object.values(r).filter(x=>x.Type==='AWS::Logs::LogGroup')){
  assert.equal((x as any).DeletionPolicy,'Retain');assert.equal((x as any).Properties.RetentionInDays,14);
 }
 const trust=r.ScientificV2ObserverWorkflowRole.Properties.AssumeRolePolicyDocument.Statement[0];
 assert.equal(trust.Condition.ArnEquals['aws:SourceArn'],pins.observer.observerPlan.workflowVersionArn.replace(':1',''));
 assert.ok(!JSON.stringify(r).includes('AWS::Lambda::Permission'));
});
test('unqualified or foreign dispatcher versions are rejected before generating policy',()=>{
 assert.throws(()=>scientificObservationPoliciesV2({...pins,dispatcherArn:pins.dispatcherArn.replace(':1',':latest')}));
 assert.throws(()=>scientificObservationFoundationV2({...pins,dispatcherArn:pins.dispatcherArn.replace(a,'111111111111')}));
});

function deployment(){const code=(kind:string)=>({bucket:`cdk-hnb659fds-assets-${a}-us-east-1`,
 key:`scientific-v2/${kind}/${'a'.repeat(64)}.zip`,versionId:'synthetic-version',sha256Base64:Buffer.from('a'.repeat(64),'hex').toString('base64')});
 return {pins,observerCode:code('observer'),dispatcherCode:code('dispatcher')};}
test('resource proposal pins both ZIP versions/hashes and has no trigger or parent mutation',()=>{
 const input=deployment(),r=scientificObservationResourcesV2(input);assert.equal(Object.keys(r).length,11);
 for(const kind of ['Observer','Dispatcher']){const f=r[`ScientificV2${kind}Function`].Properties,v=r[`ScientificV2${kind}Version`];
  assert.equal(f.Code.S3ObjectVersion,'synthetic-version');assert.equal(f.Timeout,30);assert.equal(f.MemorySize,256);assert.equal(f.ReservedConcurrentExecutions,1);
  assert.equal(v.Properties.CodeSha256,input.observerCode.sha256Base64);assert.equal(v.DeletionPolicy,'Retain');
 }
 assert.equal(r.ScientificV2ObserverWorkflow.Properties.StateMachineType,'STANDARD');
 assert.deepEqual(r.ScientificV2ObserverWorkflow.Properties.LoggingConfiguration,{Level:'OFF',IncludeExecutionData:false});
 assert.deepEqual(r.ScientificV2ObserverWorkflowVersion.Properties.StateMachineRevisionId,{'Fn::GetAtt':['ScientificV2ObserverWorkflow','StateMachineRevisionId']});
 const baseline={Resources:{Existing:{Type:'Test',Properties:{Keep:true}}},Outputs:{Existing:{Value:'keep'}}};
 const copy=structuredClone(baseline),next=addScientificObservationResourcesV2(baseline,input);
 assert.deepEqual(baseline,copy);assert.deepEqual(next.Resources.Existing,copy.Resources.Existing);assert.deepEqual(next.Outputs,copy.Outputs);
 assert.throws(()=>addScientificObservationResourcesV2(next,input),/already exists/);
 assert.ok(!Object.values(r).some(x=>['AWS::Lambda::Permission','AWS::Lambda::EventSourceMapping','AWS::ECS::Service'].includes(x.Type)));
});
test('mutable/foreign artifact references fail before producing a resource proposal',()=>{
 for(const change of [{versionId:'null'},{versionId:''},{key:'scientific-v2/observer/latest.zip'},
  {bucket:'foreign-bucket'},{sha256Base64:'invalid'}]){
  const d=deployment();Object.assign(d.observerCode,change);assert.throws(()=>scientificObservationResourcesV2(d));
 }
});
