import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificAdaptiveWorkflowDefinitionV2 } from '../lib/scientific-adaptive-workflow-v2.js';
import { scientificStagesV2, type ScientificStageV2 } from '../lib/scientific-work-contract-v2.js';
import {
  projectScientificPilotLaunchV2, projectScientificPilotObserverV2, projectScientificPilotParentV2, reviewScientificPilotParentChangeSetV2, resolveScientificPilotParentPolicyV2, reviewScientificPilotTimingV2,
} from '../lib/scientific-pilot-window-projection-v2.js';

const account = '000000000000';
const lambda = 'arn:aws:lambda:us-east-1:' + account + ':function:adaptive-rho-dev-';
const pilot = Object.freeze({
  campaign: 'v2-pilot-adaptive-study-20261204',
  configurationHash: 'sha256:' + '1'.repeat(64),
  unitsPerShard: 44, unitSeconds: 120, workerSeconds: 6000, workerPreparationAndPublicationSeconds: 720,
  executionCollectionWaitSeconds: 140, executionLaunchWorkflowSeconds: 6600,
  executionWaitSeconds: 110, executionObserverSeconds: 6800, executionParentSeconds: 7000, parentSeconds: 11800,
});
const templateHash = (x: unknown) => contentHash(Buffer.from(JSON.stringify(x)));
const parent = 'ScientificV2Workflow80641A01';
const role = 'ScientificV2RoleDefaultPolicy9858D04E';
const old = {
  dispatcher: lambda + 'scientific-dispatcher:56',
  launch: lambda + 'adaptive-launch:79',
  completion: lambda + 'adaptive-completion:41',
};
const newDispatcher = lambda + 'scientific-dispatcher:80';
function templateFixture() {
  const archived = process.env.PILOT_PARENT_REHEARSAL_TEMPLATE;
  if (archived) return JSON.parse(readFileSync(archived, 'utf8').replaceAll('<ACCOUNT_ID>', account));
  const marker = 'test-gate-reference';
  const queues = Object.fromEntries(scientificStagesV2.map(stage => [stage, 'unused'])) as
    unknown as Record<ScientificStageV2, string>;
  const base = scientificAdaptiveWorkflowDefinitionV2(queues, marker, old.dispatcher, {
    launchArn: old.launch, completionGateArn: old.completion, executionTimeoutSeconds: 1335,
  });
  base.States.VerifyAdaptivePair.Retry = [{
    ErrorEquals: ['Lambda.TooManyRequestsException'], IntervalSeconds: 2, BackoffRate: 2, MaxAttempts: 2,
  }];
  const parts = JSON.stringify(base).split(marker).flatMap((part, i) =>
    i ? [{ 'Fn::GetAtt': ['ScientificV2GateBCAB9F22', 'Arn'] }, part] : [part]);
  return { Resources: {
    [parent]: { Type: 'AWS::StepFunctions::StateMachine',
      Properties: { StateMachineType: 'STANDARD', DefinitionString: { 'Fn::Join': ['', parts] } } },
    [role]: { Type: 'AWS::IAM::Policy', Properties: { PolicyDocument: { Statement: [
      { Effect: 'Allow', Action: ['lambda:InvokeFunction'], Resource: Object.values(old),
        Condition: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } },
    ] } } },
  } };
}
function definition(template: any) {
  return JSON.parse(template.Resources[parent].Properties.DefinitionString['Fn::Join'][1]
    .map((p: unknown) => typeof p === 'string' ? p : 'gate').join(''));
}


test('parent change-set reviewer accepts the exact gate intrinsic effects in both views',()=>{
 const before=templateFixture();
 const gate='ScientificV2GateBCAB9F22';
 (before.Resources as any)[gate]={Type:'AWS::Lambda::Function',Properties:{
  FunctionName:'adaptive-rho-dev-scientific-v2-gate',Runtime:'nodejs22.x',Handler:'index.handler',MemorySize:256,Timeout:25,
  Code:{S3Bucket:{'Fn::Sub':'cdk-hnb659fds-assets-${AWS::AccountId}-us-east-1'},S3Key:'old.zip',S3ObjectVersion:'old'}
 }};
 const p=projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,
  {sha256:'sha256:'+'2'.repeat(64),versionId:'fixture-version'});
 const direct=(evaluation:string,property:string,path?:string)=>({Evaluation:evaluation,ChangeSource:'DirectModification',
  Target:{Attribute:'Properties',Name:property,RequiresRecreation:'Never',...(path?{Path:path}:{})}});
 const dependency=(property:string,path?:string)=>({...direct('Dynamic',property,path),ChangeSource:'ResourceAttribute',CausingEntity:gate+'.Arn'});
 const view=(details:Record<string,any[]>)=>({StackName:'AdaptiveRhoPlatform-dev-ControlPlane',ChangeSetId:'change',
  StackId:'stack',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
  Changes:Object.entries(details).map(([id,Details])=>({Type:'Resource',ResourceChange:{
   LogicalResourceId:id,ResourceType:p.template.Resources[id].Type,Action:'Modify',Replacement:'False',Scope:['Properties'],Details
  }}))});
 const standard=view({[gate]:[direct('Static','Code')],[role]:[direct('Dynamic','PolicyDocument'),dependency('PolicyDocument')],
  [parent]:[direct('Dynamic','DefinitionString'),dependency('DefinitionString')]});
 const detailed=view({[gate]:['S3Key','S3ObjectVersion'].map(x=>direct('Static','Code','/Properties/Code/'+x)),
  [role]:[0,1,2].map(i=>direct('Static','PolicyDocument','/Properties/PolicyDocument/Statement/0/Resource/'+i)),
  [parent]:[direct('Dynamic','DefinitionString','/Properties/DefinitionString'),dependency('DefinitionString','/Properties/DefinitionString')]});
 reviewScientificPilotParentChangeSetV2(before,p,standard,detailed,p.template);
 const foreign=structuredClone(standard);
 foreign.Changes[1].ResourceChange.Details[1].CausingEntity='ForeignFunction.Arn';
 assert.throws(()=>reviewScientificPilotParentChangeSetV2(before,p,foreign,detailed,p.template),/unexpected pilot parent effect/);
 const wider=structuredClone(detailed);
 wider.Changes[1].ResourceChange.Details[2].Target.Path='/Properties/PolicyDocument/Statement/0/Action';
 assert.throws(()=>reviewScientificPilotParentChangeSetV2(before,p,standard,wider,p.template),/unexpected pilot parent effect/);
});


test('parent IAM readback resolves only the exact stack gate and six queues',()=>{
 const gate='ScientificV2GateBCAB9F22',gateArn=lambda+'scientific-v2-gate',fn={ 'Fn::GetAtt':[gate,'Arn'] };
 const before=templateFixture() as any;
 const inventory:Record<string,{type:string;physicalId:string}>={[gate]:{type:'AWS::Lambda::Function',physicalId:'adaptive-rho-dev-scientific-v2-gate'}};
 const statements=before.Resources[role].Properties.PolicyDocument.Statement;
 statements.unshift({Effect:'Allow',Action:'lambda:InvokeFunction',Resource:[fn,{'Fn::Join':['',[fn,':*']]}]});
 for(const stage of scientificStagesV2){
  const id='Queue'+stage,name='adaptive-rho-dev-scientific-v2-'+stage;
  before.Resources[id]={Type:'AWS::SQS::Queue',Properties:{QueueName:name}};
  inventory[id]={type:'AWS::SQS::Queue',physicalId:'https://sqs.us-east-1.amazonaws.com/'+account+'/'+name};
  statements.push({Effect:'Allow',Action:'sqs:SendMessage',Resource:{'Fn::GetAtt':[id,'Arn']}});
 }
 const result=resolveScientificPilotParentPolicyV2(before,account,gateArn,inventory);
 assert.deepEqual(result.Statement[0].Resource,[gateArn,gateArn+':*']);
 assert.equal(result.Statement[2].Resource,'arn:aws:sqs:us-east-1:'+account+':adaptive-rho-dev-scientific-v2-generation');
 const wrong=structuredClone(inventory);wrong.Queuegeneration.physicalId=inventory.Queueevaluation.physicalId;
 assert.throws(()=>resolveScientificPilotParentPolicyV2(before,account,gateArn,wrong));
 statements[2].Resource={'Fn::GetAtt':['QueuetrainingForeign','Arn']};
 assert.throws(()=>resolveScientificPilotParentPolicyV2(before,account,gateArn,inventory),/unexpected parent policy resource intrinsic/);
});

test('full pilot serial workload and accepted handoff fit while legacy cap fails', () => {
  const review = reviewScientificPilotTimingV2(pilot);
  assert.equal(review.serialWorkSeconds, 5280);
  assert.equal(review.latestStoppedSeconds, 6250);
  assert.equal(review.latestAggregatePublicationSeconds, 6520);
  assert.equal(review.latestHandoffSeconds, 6690);
  assert.equal(review.parentMinimumSeconds, 11740);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, executionCollectionWaitSeconds: 10 }), /collector can exhaust/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, executionLaunchWorkflowSeconds: 630 }), /launch workflow can expire/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, workerSeconds: 420 }), /serial units/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, executionWaitSeconds: 10 }), /exhaust funded calls/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, executionObserverSeconds: 6200 }), /ends before handoff/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, executionParentSeconds: 6900 }), /companion margin/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, parentSeconds: 7200 }), /all stages/);
  assert.throws(() => reviewScientificPilotTimingV2({ ...pilot, unitSeconds: 110 }));
});

test('long observer starts its handoff for last permissible STOPPED through varied poll latency', () => {
  const review = reviewScientificPilotTimingV2(pilot);
  const boundary = review.latestAggregatePublicationSeconds;
  for (let launchLag = 0; launchLag <= 30; launchLag++) {
    for (const response of [(i: number) => 0, (_: number) => 30, (i: number) => (i * 19) % 31]) {
      let now = launchLag;
      let completed = false;
      for (let call = 0; call < review.observationsPerStage; call++) {
        assert(review.executionParentSeconds - now >= 270);
        if (now >= boundary) {
          const handoff = now + response(call);
          assert(handoff <= review.latestHandoffSeconds);
          assert(handoff + 210 + 30 <= review.executionParentSeconds);
          completed = true;
          break;
        }
        now += response(call) + review.executionWaitSeconds;
      }
      assert(completed, 'observer silently exhausted its funded calls');
    }
  }
});

test('archived current parent switches to observed execution then reduction and exact invoke policy', () => {
  const before = templateFixture(), baseline = templateHash(before);
  const p = projectScientificPilotParentV2(before, baseline, old, newDispatcher, pilot);
  const after = p.template, original = definition(before), projected = definition(after);
  assert.equal(templateHash(before), baseline);
  assert.equal(p.deploymentAuthorized, false);
  assert.deepEqual(p.modifiedLogicalIds, [parent, role]);
  assert.notEqual(p.templateHash, baseline);
  assert.equal(projected.TimeoutSeconds, 11800);
  assert.equal(projected.States.DispatchExecution.TimeoutSeconds, 7000);
  assert.equal(projected.States.DispatchReduction.TimeoutSeconds, 900);
  assert.equal(projected.States.DispatchExecution.Next, 'VerifyExecution');
  assert.equal(projected.States.VerifyExecution.Next, 'DispatchReduction');
  assert.equal(projected.States.DispatchReduction.Next, 'VerifyReduction');
  assert.equal(projected.States.VerifyReduction.Next, 'Succeeded');
  assert.match(projected.States.DispatchReduction.Parameters.Payload.work['dependencies.$'], /\$\.results\.execution/);
  for (const suffix of ['Generation', 'Evaluation', 'Training', 'Selection', 'Execution', 'Reduction']) {
    assert.equal(projected.States['Dispatch' + suffix].Parameters.FunctionName, newDispatcher);
    assert.equal(projected.States['Dispatch' + suffix].Retry, undefined);
    assert.equal(projected.States['Verify' + suffix].Parameters.FunctionName, 'gate');
  }
  for (const name of ['Begin', 'Cancel', 'Failed', 'CancellationUnconfirmed'])
    assert.deepEqual(projected.States[name], original.States[name]);
  assert.equal(projected.States.VerifyAdaptivePair, undefined);
  const statements = after.Resources[role].Properties.PolicyDocument.Statement;
  const invoke = statements.find((x: any) => Array.isArray(x.Resource) && x.Resource.includes(newDispatcher));
  assert.deepEqual(invoke.Resource, [newDispatcher]);
  for (const name of Object.keys(before.Resources))
    if (![parent, role].includes(name)) assert.deepEqual(after.Resources[name], before.Resources[name]);
  assert.deepEqual(Object.keys(after.Resources), Object.keys(before.Resources));
});

test('offline cutover fails closed on template and IAM drift', () => {
  const before = templateFixture(), baseline = templateHash(before);
  assert.throws(() => projectScientificPilotParentV2(before, baseline, old, newDispatcher.replace(':80', ''), pilot));
  assert.throws(() => projectScientificPilotParentV2(before, baseline, old, newDispatcher.replace(account, '111111111111'), pilot));
  before.Resources[role].Properties.PolicyDocument.Statement.find((x: any) =>
    Array.isArray(x.Resource) && x.Resource.includes(old.dispatcher)).Resource.push('*');
  assert.throws(() => projectScientificPilotParentV2(before, baseline, old, newDispatcher, pilot), /baseline changed/);
  assert.throws(() => projectScientificPilotParentV2(before, templateHash(before), old, newDispatcher, pilot), /resources mismatch/);
});

test('scientific observer preserves attempt ceiling and 10s wait for the short stages', () => {
  const observer = projectScientificPilotObserverV2(lambda + 'scientific-observer:71', account, pilot);
  assert.equal(observer.TimeoutSeconds, 6800);
  assert.match(String(observer.States.Wait.Seconds), /"execution" \? 110 : 10/);
  assert.match(String(observer.States.Check.Choices[0].Condition), /attempt < 64/);
  assert.match(String(observer.States.Check.Choices[0].Condition), />= 270/);
  assert.throws(() => projectScientificPilotObserverV2(lambda + 'scientific-observer:71', '111111111111', pilot));
});

test('collector retains 48 calls and can publish after both late STOPPED observations', () => {
  const launch = projectScientificPilotLaunchV2(lambda + 'scientific-controller:70', account, pilot);
  const t = reviewScientificPilotTimingV2(pilot);
  assert.equal(launch.States.Wait.Seconds, 140);
  assert.equal(launch.TimeoutSeconds, 6600);
  assert.match(String(launch.States.CheckCollection.Choices[0].Condition), /poll < 48/);
  assert.match(String(launch.States.CheckCollection.Choices[0].Condition), />= 335/);
  assert.match(String(launch.States.Stage.Choices[0].Condition), /"execution"/);
  for (let launchComplete = 0; launchComplete <= 160; launchComplete++) {
    for (const response of [(i: number) => 0, (i: number) => 65, (i: number) => (i * 19) % 66]) {
      let now = launchComplete;
      let published = false;
      for (let call = 0; call < t.collectionsPerExecution; call++) {
        assert(t.executionParentSeconds - now >= 335);
        if (now >= t.latestStoppedSeconds) {
          assert(now + response(call) <= t.latestAggregatePublicationSeconds);
          published = true;
          break;
        }
        now += response(call) + t.executionCollectionWaitSeconds;
      }
      assert(published, 'collector exhausted funded attempts before publishing the late aggregate');
    }
  }
});


test('scientific parent changes gate code with the workflow while preserving function scope',()=>{
  const before=templateFixture(), id='ScientificV2GateBCAB9F22';
  const bucket={'Fn::Sub':'cdk-hnb659fds-assets-${AWS::AccountId}-us-east-1'};
  const oldCode={S3Bucket:bucket,S3Key:'previous.zip',S3ObjectVersion:'old-version'};
  const properties={FunctionName:'adaptive-rho-dev-scientific-v2-gate',Runtime:'nodejs22.x',
    Handler:'index.handler',MemorySize:256,Timeout:25,Code:oldCode,Environment:{Variables:{CONTROL_TABLE_NAME:'fixed'}}};
  before.Resources[id]={Type:'AWS::Lambda::Function',Properties:properties};
  const sha256='sha256:'+'b'.repeat(64);
  const projected=projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,{sha256,versionId:'next-version'});
  assert.equal(projected.modifiedLogicalIds.length,3);
  assert.deepEqual(projected.template.Resources[id].Properties,{...properties,
    Code:{S3Bucket:bucket,S3Key:'b'.repeat(64)+'.zip',S3ObjectVersion:'next-version'}});
  const key='scientific-v2/gate/'+sha256.slice(7)+'.zip';
  const published=projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,{sha256,versionId:'exact-published-version',key});
  assert.deepEqual(published.template.Resources.ScientificV2GateBCAB9F22.Properties.Code,{
    S3Bucket:before.Resources.ScientificV2GateBCAB9F22.Properties.Code.S3Bucket,
    S3Key:key,S3ObjectVersion:'exact-published-version',
  });
  assert.throws(()=>projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,
    {sha256,versionId:'exact-published-version',key:'scientific-v2/finalizer/'+sha256.slice(7)+'.zip'}),/key and digest differ/);
  assert.throws(()=>projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,{sha256,versionId:'PENDING'}));
  before.Resources[id].Properties.Runtime='legacy';
  assert.throws(()=>projectScientificPilotParentV2(before,templateHash(before),old,newDispatcher,pilot,{sha256,versionId:'next-version'}));
});


test('a second scientific pilot rebinds all six dispatch states and IAM, preserving the verified timing and gate',()=>{
 const scaffold=templateFixture();
 scaffold.Resources[role].Properties.PolicyDocument.Statement.unshift({Effect:'Allow',Action:['sqs:SendMessage'],Resource:['synthetic-queue']});
 const first=projectScientificPilotParentV2(scaffold,templateHash(scaffold),old,newDispatcher,pilot);
 const nextTiming={...pilot,campaign:'v2-pilot-adaptive-study-20261205',configurationHash:'sha256:'+'e'.repeat(64)};
 const nextArn=lambda+'scientific-dispatcher:81';
 const expected={dispatcher:newDispatcher,timing:pilot};
 const revised=projectScientificPilotParentV2(first.template,first.templateHash,expected,nextArn,nextTiming);
 const previous=definition(first.template),next=definition(revised.template);
 for(const stage of scientificStagesV2){
  const suffix=stage[0].toUpperCase()+stage.slice(1);
  assert.equal(next.States['Dispatch'+suffix].Parameters.FunctionName,nextArn);
  previous.States['Dispatch'+suffix].Parameters.FunctionName=nextArn;
 }
 assert.deepEqual(next,previous);
 assert.deepEqual(revised.template.Resources[role].Properties.PolicyDocument.Statement[1].Resource,[nextArn]);
 assert.deepEqual(revised.modifiedLogicalIds,[parent,role]);
 const view=(detailed:boolean)=>({StackName:'AdaptiveRhoPlatform-dev-ControlPlane',ChangeSetId:'retry',
  StackId:'stack',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',
  Changes:[parent,role].map(id=>{
   const name=id===parent?'DefinitionString':'PolicyDocument';
   const path=id===parent?'/Properties/DefinitionString':'/Properties/PolicyDocument/Statement/0/Resource/0';
   const policyContext=detailed&&id===role;
   return {Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:revised.template.Resources[id].Type,
    ...(policyContext?{BeforeContext:JSON.stringify({Properties:first.template.Resources[role].Properties}),
      AfterContext:JSON.stringify({Properties:revised.template.Resources[role].Properties})}:{}),
    Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[{
     Evaluation:id===parent?'Dynamic':'Static',ChangeSource:'DirectModification',
     Target:{Attribute:'Properties',Name:name,RequiresRecreation:'Never',...(detailed?{Path:path}:{}),
      ...(policyContext?{BeforeValue:newDispatcher,AfterValue:nextArn,AttributeChangeType:'Modify'}:{})},
    }]}};
  }),
 });
 reviewScientificPilotParentChangeSetV2(first.template,revised,view(false),view(true),revised.template);
 const wrongValue=view(true);
 wrongValue.Changes[1].ResourceChange.Details[0].Target.AfterValue=lambda+'scientific-dispatcher:82';
 assert.throws(()=>reviewScientificPilotParentChangeSetV2(first.template,revised,view(false),wrongValue,revised.template));
 const wrongContext=view(true);
 const context=JSON.parse(wrongContext.Changes[1].ResourceChange.AfterContext!);
 context.Properties.PolicyDocument.Statement[0].Resource=['foreign-queue'];
 wrongContext.Changes[1].ResourceChange.AfterContext=JSON.stringify(context);
 assert.throws(()=>reviewScientificPilotParentChangeSetV2(first.template,revised,view(false),wrongContext,revised.template),/unreviewed IAM context change/);
 const altered=view(true);
 altered.Changes[1].ResourceChange.Details[0].Target.Path='/Properties/PolicyDocument/Statement/0/Condition';
 assert.throws(()=>reviewScientificPilotParentChangeSetV2(first.template,revised,view(false),altered,revised.template));
 assert.throws(()=>projectScientificPilotParentV2(first.template,first.templateHash,expected,nextArn,
  {...nextTiming,parentSeconds:nextTiming.parentSeconds+1}),/timing drift/);
 const wrong=structuredClone(first.template);
 wrong.Resources[role].Properties.PolicyDocument.Statement[1].Resource.push('*');
 assert.throws(()=>projectScientificPilotParentV2(wrong,templateHash(wrong),expected,nextArn,nextTiming));
});
