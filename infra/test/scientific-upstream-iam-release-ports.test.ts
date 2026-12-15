import test from 'node:test';import assert from 'node:assert/strict';
import {upstreamIamSimulator} from './fixtures/scientific-upstream-iam-release.js';
import {reviewUpstreamIamRelease} from '../lib/scientific-upstream-iam-release-review.js';
import {composeUpstreamIamRelease} from '../scripts/support/scientific-upstream-iam-release-ports.js';
import {adaptiveReleaseIamReadScope,adaptiveReleaseS3Scope,createAdaptiveReleaseAwsSession,adaptiveReleaseDefaultCallLimit} from '../scripts/support/adaptive-release-aws-session.js';
import {decodeReleasePolicy,resolveReleaseIamValue,inspectReleaseIamDocuments} from '../scripts/support/adaptive-release-iam-readback.js';

for(const dependent of [false,true])test('five observed upstream phases then13 IAM docs; optional retained dependencies='+dependent,async()=>{
  const f=await upstreamIamSimulator(dependent),result=await f.run();assert.equal(result.status,'complete');assert.equal(f.c.projection.modified.length,13);
  assert(f.prior.records.has('upstream-workflows/complete'));assert(f.prior.records.has('upstream-iam/complete'));
  assert.equal(f.calls.filter(x=>x.op==='cloudformation:execute-change-set').length,1);
  assert(!f.calls.some(x=>/invoke|start-execution|run-task|put-role-policy|delete/.test(x.op)));
  assert(f.calls.some(x=>x.op==='iam:get-policy-version'&&x.input.VersionId==='v7'));
  const read=f.saved.find(x=>x.label==='upstream-iam-readback').value;assert.equal(read.readback.qualified.publishedPlanStillUsesRetainedTasks,true);
  assert(!JSON.stringify(f.saved).includes('000000000000'));assert(!JSON.stringify(f.saved).includes('DO-NOT-SAVE'));
  const n=f.calls.length;assert.equal((await f.run()).status,'already-complete');assert.equal(f.calls.length,n);
  assert(f.calls.length+3<adaptiveReleaseDefaultCallLimit,'bounded phase session covers fresh checks and credential acquisition');
});
test('IAM transaction accepts the exact reversed AWS dependency-view orientation',async()=>{
  const f=await upstreamIamSimulator(true);f.state.reverseViews=true;const result=await f.run();assert.equal(result.status,'complete');
  assert(f.prior.records.has('upstream-iam/complete'));assert.equal(f.calls.filter(x=>x.op==='cloudformation:execute-change-set').length,1);
});
test('IAM review accepts only the evidenced expanded view without ControllerFunction',async()=>{
  const f=await upstreamIamSimulator(true),minimal=f.views(false),expanded=f.views(true),controller='ScientificV2ControllerFunction',
    review=(a:any,b:any)=>reviewUpstreamIamRelease(f.input.before,f.c.projection,f.c.effects,a,b,f.c.projection.template),
    observed=structuredClone(expanded);
  observed.Changes=observed.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId!==controller);
  assert.equal(review(observed,minimal).reviewPassed,true);assert.equal(review(minimal,observed).reviewPassed,true);
  const partial=structuredClone(observed);partial.Changes=partial.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId!=='ScientificV2DispatcherFunction');
  assert.throws(()=>review(partial,minimal),/incompatible two-view dependency sets/);
  const extra=structuredClone(observed);extra.Changes.push({...expanded.Changes[0],ResourceChange:{...expanded.Changes[0].ResourceChange,LogicalResourceId:'UnknownDependency'}});
  assert.throws(()=>review(extra,minimal));
  const wrongPair=structuredClone(observed);wrongPair.Changes=wrongPair.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId!=='ScientificV2EvaluationTask');
  assert.throws(()=>review(observed,wrongPair));
});
for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])test('IAM transaction reconciles lost '+op+' without replay',async()=>{
  const f=await upstreamIamSimulator(true);f.state.lostAck=op;await assert.rejects(f.run(),/lost acknowledgement/);await f.run('reconcile');await f.run();
  assert.equal(f.calls.filter(x=>x.op===op).length,1);assert(f.prior.records.has('upstream-iam/complete'));
});
for(const fault of ['plan-bytes','active','trust-drift','boundary-drift','partial-iam','extra-inline','extra-managed'])test('IAM preflight refuses '+fault+' before publication',async()=>{
  const f=await upstreamIamSimulator();f.state.fault=fault;await assert.rejects(f.run());assert(!f.calls.some(x=>x.op==='s3:put-object'));
});
for(const fault of ['inline-drift','managed-drift','latest-drift','new-task-drift','old-task-inactive','new-workflow-drift','new-task-foreign'])test('IAM readback refuses '+fault+' instead of completion',async()=>{
  const f=await upstreamIamSimulator(true);f.state.fault=fault;await assert.rejects(f.run());assert.equal(f.state.executed,true);assert(!f.prior.records.has('upstream-iam/complete'));
});
for(const op of ['iam:get-role','iam:get-role-policy','iam:get-policy-version','ecs:describe-task-definition','cloudformation:execute-change-set'])test('IAM release AccessDenied stops at '+op,async()=>{
  const f=await upstreamIamSimulator();f.state.fault=op;await assert.rejects(f.run(),/AccessDenied/);assert.equal(f.calls.at(-1)?.op,op);assert(!f.prior.records.has('upstream-iam/complete'));
});
test('both IAM views reject hidden dependent changes, replacement deletion, missing edits and view disagreements',async()=>{
  const f=await upstreamIamSimulator(true),standard=f.views(false),detailed=f.views(true),review=(s:any,x:any,t:any=f.c.projection.template)=>reviewUpstreamIamRelease(f.input.before,f.c.projection,f.c.effects,s,x,t);
  assert.equal(review(standard,detailed).reviewPassed,true);
  for(const mutate of [(v:any)=>v.Changes.pop(),(v:any)=>v.Changes[0].ResourceChange.Action='Remove',
    (v:any)=>v.Changes[0].ResourceChange.Replacement='Conditional',(v:any)=>v.NextToken='MORE',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.ResourceType==='AWS::ECS::TaskDefinition').ResourceChange.PolicyAction='ReplaceAndDelete',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.ResourceType==='AWS::Lambda::Function').ResourceChange.Details[0].Target.Name='Code',
    (v:any)=>v.Changes[0].ResourceChange.Details[0].Target.Name='AssumeRolePolicyDocument']){
    const bad=structuredClone(detailed);mutate(bad);assert.throws(()=>review(standard,bad));}
  assert.throws(()=>review(standard,detailed,{...f.c.projection.template,Description:'UNREVIEWED'}));
  assert.equal(review(detailed,standard).reviewPassed,true);
  const partial=structuredClone(detailed);partial.Changes=partial.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId!=='ScientificV2GenerationTask');assert.throws(()=>review(standard,partial));
  const wrongStandard=structuredClone(standard);wrongStandard.Changes.push(structuredClone(detailed.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2GenerationTask')!));assert.throws(()=>review(wrongStandard,detailed));
  assert.throws(()=>review(detailed,structuredClone(detailed)));
  const empty=f.views(false);empty.Changes=empty.Changes.filter((x:any)=>f.c.projection.modified.includes(x.ResourceChange.LogicalResourceId));assert.equal(review(empty,structuredClone(empty)).reviewPassed,true);
  const mismatchedPrimary=structuredClone(standard);mismatchedPrimary.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2ControllerPolicyA')!.ResourceChange.Replacement='Conditional';assert.throws(()=>review(mismatchedPrimary,detailed));
  f.state.fault='extra-change';await assert.rejects(f.run());assert.equal(f.state.executed,false);
});
test('IAM review accepts only exact passive workflow Definition reevaluations',async()=>{
  const f=await upstreamIamSimulator(true),review=(s:any,x:any)=>reviewUpstreamIamRelease(f.input.before,f.c.projection,f.c.effects,s,x,f.c.projection.template),
    passive=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'] as const,make=(detailed:boolean)=>{const v=f.views(detailed);for(const id of passive){const r:any=v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===id)!.ResourceChange;
      r.Details=[{Target:{Attribute:'Properties',Name:'Definition',Path:'/Properties/Definition',RequiresRecreation:'Never'},Evaluation:'Static',ChangeSource:'DirectModification'}];}return v;};
  const standard=make(false),good=make(true);assert.equal(review(standard,good).reviewPassed,true);
  for(const mutate of [(v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===passive[0]).ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===passive[0]).ResourceChange.Details[0].ChangeSource='ResourceReference',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===passive[0]).ResourceChange.Details[0].CausingEntity='ScientificV2FinalizerRole',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===passive[0]).ResourceChange.Details[0].Target.Path='/Properties/RoleArn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId===passive[0]).ResourceChange.Replacement='Conditional']){
    const bad=make(true);mutate(bad);assert.throws(()=>review(standard,bad));}
  const changedTemplate=structuredClone(f.c.projection.template);changedTemplate.Resources.ScientificV2LaunchWorkflow.Properties.Definition.States={};
  assert.throws(()=>reviewUpstreamIamRelease(f.input.before,{...f.c.projection,template:changedTemplate},f.c.effects,standard,good,changedTemplate));
});
test('IAM review admits the evidenced controller Definition only through the narrow option',async()=>{
  const f=await upstreamIamSimulator(true),id='AdaptiveControllerWorkflow',
    controllerResource=structuredClone(f.input.before.Resources.ScientificV2FinalizerCompanion);
  controllerResource.Properties.RoleArn={'Fn::GetAtt':['AdaptiveControllerWorkflowRole','Arn']};
  f.input.before.Resources[id]=controllerResource;f.c.projection.template.Resources[id]=structuredClone(controllerResource);
  const expanded=f.views(true),compact=f.views(false),
    controller:any=structuredClone(compact.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion')!);
  controller.ResourceChange.LogicalResourceId=id;
  controller.ResourceChange.Details=[{Target:{Attribute:'Properties',Name:'Definition',Path:'/Properties/Definition',RequiresRecreation:'Never'},
    Evaluation:'Static',ChangeSource:'DirectModification'}];
  controller.ResourceChange.BeforeContext=JSON.stringify(f.input.before.Resources[id]);
  controller.ResourceChange.AfterContext=JSON.stringify(f.input.before.Resources[id]);
  compact.Changes.push(controller);
  const review=(a:any,b:any,t:any=f.c.projection.template,o:any={additionalPassiveWorkflowIds:[id]})=>
    reviewUpstreamIamRelease(f.input.before,f.c.projection,f.c.effects,a,b,t,o);
  assert.equal(review(expanded,compact).reviewPassed,true);
  assert.throws(()=>reviewUpstreamIamRelease(f.input.before,f.c.projection,f.c.effects,expanded,compact,f.c.projection.template));
  const wrongMetadata:any=structuredClone(compact);wrongMetadata.Changes.at(-1)!.ResourceChange.Details[0].Evaluation='Dynamic';
  assert.throws(()=>review(expanded,wrongMetadata));
  const changedContext:any=structuredClone(compact),parsed=JSON.parse(changedContext.Changes.at(-1)!.ResourceChange.AfterContext);
  parsed.Properties.StateMachineType='EXPRESS';changedContext.Changes.at(-1)!.ResourceChange.AfterContext=JSON.stringify(parsed);
  assert.throws(()=>review(expanded,changedContext));
  const changedTemplate=structuredClone(f.c.projection.template);changedTemplate.Resources[id].Properties.Definition.States={};
  assert.throws(()=>review(expanded,compact,changedTemplate));
  assert.throws(()=>review(expanded,compact,f.c.projection.template,{additionalPassiveWorkflowIds:['UnknownWorkflow']}));
});
test('composition refuses forged predecessor slots, task image, plan bytes and baseline hash',async()=>{
  const f=await upstreamIamSimulator();for(const mutate of [(x:any)=>x.binding.launch.controllerArn+='9',(x:any)=>x.originalHash='sha256:'+'f'.repeat(64),
    (x:any)=>x.planRaw+=' ',(x:any)=>delete x.retained.ScientificV2ObserverWorkflowVersion,
    (x:any)=>x.tasks.ScientificV2GenerationTask.taskDefinition.containerDefinitions[0].image+='9']){
    const bad=structuredClone(f.input);mutate(bad);assert.throws(()=>composeUpstreamIamRelease(bad));}
});
test('IAM decoding accepts native/URL-encoded documents and rejects unknown intrinsics',()=>{
  const p={Version:'2012-10-17',Statement:[]};assert.deepEqual(decodeReleasePolicy(p),p);assert.deepEqual(decodeReleasePolicy(JSON.stringify(p)),p);assert.deepEqual(decodeReleasePolicy(encodeURIComponent(JSON.stringify(p))),p);
  assert.throws(()=>resolveReleaseIamValue({'Fn::Sub':'unknown'},{Resources:{}},{},'000000000000'));
});
test('managed default-version race is rejected by second metadata read',async()=>{
  const f=await upstreamIamSimulator(),id='ScientificV2ControllerPolicyA',resource=f.input.before.Resources[id],arn=f.input.beforeInventory[id].physicalId;let reads=0;
  await assert.rejects(inspectReleaseIamDocuments(f.input.before,f.input.beforeInventory,f.input.account,[id],async op=>{
    if(op==='iam:get-policy')return {Policy:{Arn:arn,PolicyName:resource.Properties.ManagedPolicyName,IsAttachable:true,DefaultVersionId:++reads===1?'v5':'v6'}};
    assert.equal(op,'iam:get-policy-version');return {PolicyVersion:{VersionId:'v5',IsDefaultVersion:true,Document:resource.Properties.PolicyDocument}};
  }));assert.equal(reads,2);
});
test('session IAM and published-plan access remain narrow read-only; refusal precedes credential access',async()=>{
  const a='000000000000',q={Bucket:`adaptive-rho-dev-artifacts-${a}-us-east-1`,ExpectedBucketOwner:a,Key:'scientific-v2/launch-plans/v2-local/'+'a'.repeat(64)+'.json',VersionId:'LOCAL',ChecksumMode:'ENABLED'};
  assert.equal(adaptiveReleaseS3Scope(a,'s3:get-object',q),'artifact');assert.throws(()=>adaptiveReleaseS3Scope(a,'s3:put-object',q));
  adaptiveReleaseIamReadScope(a,'iam:get-role',{RoleName:'adaptive-rho-dev-scientific-observer'});
  for(const [op,p] of [['iam:get-role',{RoleName:'Administrator'}],['iam:get-policy',{PolicyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
    ['iam:put-role-policy',{RoleName:'adaptive-rho-dev-scientific-observer'}]] as const){
    assert.throws(()=>adaptiveReleaseIamReadScope(a,op,p));await assert.rejects(createAdaptiveReleaseAwsSession({account:a,allowMutations:false})(op,p));}
});
test('pending creation/update can resume without repeated publication or execution',async()=>{
  const f=await upstreamIamSimulator(true);f.state.creating=true;assert.equal((await f.run()).status,'pending-change-set');
  f.state.creating=false;f.state.pending=true;assert.equal((await f.run()).status,'pending-readback');
  f.state.pending=false;assert.equal((await f.run('reconcile')).status,'complete');
  for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])assert.equal(f.calls.filter(x=>x.op===op).length,1);
});
