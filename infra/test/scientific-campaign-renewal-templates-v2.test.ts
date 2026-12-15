import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {prepareScientificCampaignRenewalV2,bindRenewedLaunchPlanV2} from '../lib/scientific-campaign-renewal-v2.js';
import {renewScientificCampaignTemplatesV2} from '../lib/scientific-campaign-renewal-templates-v2.js';
import {pilotRuntimeUpdate} from '../lib/pilot-runtime-update.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
const root=resolve(__dirname,'../..'),a='000000000000';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',a));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function fixture(){
 let execution=read('artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157/ExecutionPlane.redacted.json');
 const control=read('artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/ControlPlane.redacted.json');
 const oldPlan=read('artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json');
 // Anonymizing the account changes the old plan bytes/hash. Rebind this derived
 // fixture hash (including its key) only; never alter the retained source file.
 execution=JSON.parse(JSON.stringify(execution).replaceAll('1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d',hash(oldPlan).slice(7)));
 const scope=readFileSync(join(root,'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523/validator-scope.json'));
 const settingsDir='artifacts/step14b/launch-settings-eefd3744-c383-4ae8-8dbc-40a53036f0a9';
 const settings=read(settingsDir+'/manifest.json').objects.map((s:any)=>({...s,body:readFileSync(join(root,settingsDir,s.file))}));
 const p=prepareScientificCampaignRenewalV2(scope,'sha256:90b460fdc9d661765125b7776fd3270bb532b1e809f4825ea774d8336ee843c9',oldPlan,settings,'v2-'+'b'.repeat(32));
 const plan=bindRenewedLaunchPlanV2(oldPlan,p,p.settings.map((s,n)=>({key:s.key,sha256:s.sha256,bytes:s.bytes,version_id:'SYNTHETIC-new-version-'+n})));
 const old=JSON.parse(execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS);
 const now=Date.parse('2026-09-16T00:00:00Z')/1000;
 const grant={...old,campaignId:p.campaign,deadline:now+72000,controllerArn:old.controllerArn.replace(/:2$/,':3'),workflowArn:old.workflowArn.replace(/:2$/,':3'),
  plan:{key:`scientific-v2/launch-plans/${p.campaign}/${hash(plan).slice(7)}.json`,version:'SYNTHETIC-new-plan-version',sha256:hash(plan),bytes:Buffer.byteLength(JSON.stringify(plan))},
  observerPlan:{...old.observerPlan,functionArn:old.observerPlan.functionArn.replace(/:1$/,':2'),workflowVersionArn:old.observerPlan.workflowVersionArn.replace(/:1$/,':2')}};
 const code=(kind:string)=>({bucket:`cdk-hnb659fds-assets-${a}-us-east-1`,key:`scientific-v2/${kind}/${'b'.repeat(64)}.zip`,versionId:'SYNTHETIC-new-code-version',sha256Base64:Buffer.from('b'.repeat(64),'hex').toString('base64')});
 return {execution,executionHash:hash(execution),control,controlHash:hash(control),oldPlan,plan,grant,scopeHash:p.scopeHash,validatorImageDigest:'sha256:'+'c'.repeat(64),observerCode:code('observer'),dispatcherCode:code('launching-dispatcher'),now,repairObserverPayload:true};
}
test('actual retained baseline composes with explicit observer payload migration and bounded renewal',(t)=>{
 const i=fixture(),before=JSON.stringify(i),r=renewScientificCampaignTemplatesV2(i);assert.equal(JSON.stringify(i),before);
 assert.equal(r.added.length,5);assert.equal(r.retainedVersionReplacements.length,3);assert.equal(r.controlModified.length,2);
 for(const [id,value]of Object.entries(i.execution.Resources) as any[]){
  assert(r.execution.Resources[id],'deleted resource');
  if(!r.modified.includes(id))assert.deepEqual(r.execution.Resources[id],value);
  if(['AWS::ECS::TaskDefinition','AWS::Logs::LogGroup','AWS::Lambda::Version','AWS::EC2::SecurityGroup','AWS::DynamoDB::Table'].includes(value.Type))assert.deepEqual(r.execution.Resources[id],value);
  if(value.Type==='AWS::IAM::Role'){
   assert.deepEqual(r.execution.Resources[id].Properties.AssumeRolePolicyDocument,value.Properties.AssumeRolePolicyDocument);
   const actions=(v:any)=>JSON.stringify(v.Properties.Policies??[]).match(/"[a-z0-9]+:[A-Z][A-Za-z]+"/g)?.sort();
   assert.deepEqual(actions(r.execution.Resources[id]),actions(value),'new IAM API action');
  }
 }
 for(const id of r.retainedVersionReplacements){assert.equal(r.execution.Resources[id].DeletionPolicy,'Retain');assert.equal(r.execution.Resources[id].UpdateReplacePolicy,'Retain');}
 assert.deepEqual(r.plannedVersions,{validator:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-validator:2`,finalizer:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-finalizer:3`,observer:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-observer:2`,dispatcher:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-dispatcher:4`,controller:`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-scientific-controller:3`,observerWorkflow:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-observer:2`,companion:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:2`,launch:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-scientific-launch:3`});
 const candidate=read('artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json');
 const budget={envelope:candidate.envelope,rates:candidate.rates,validator:{...candidate.validator,functionArn:r.pins.observer.pin.functionArn,codeHash:i.validatorImageDigest,scopeHash:i.scopeHash,finalizer:{...candidate.validator.finalizer,functionArn:r.completion.finalizerArn}},launch:r.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000};
 const cost=scientificRunCostV2(budget,i.now);
 assert.equal(cost.reservedMicroUsd,973440);assert.equal(cost.estimatedMicroUsd,823136);assert.equal(cost.launchAuthorized,false);
 for(const change of [(b:any)=>{b.launch.configurationHash='sha256:'+'0'.repeat(64);},(b:any)=>{b.envelope.stages.training.imageDigest='sha256:'+'0'.repeat(64);},(b:any)=>{b.launch.campaignId='v2-unreviewed-length';}]){
  const b=structuredClone(budget);change(b);assert.throws(()=>scientificRunCostV2(b,i.now));
 }
 t.diagnostic(JSON.stringify({localFixtureOnly:true,modified:r.modified,added:r.added,retainedVersionReplacements:r.retainedVersionReplacements,controlModified:r.controlModified}));
});
test('legacy observer cannot be renewed silently; explicit repair cannot hide other definition drift',()=>{
 const missing=fixture();missing.repairObserverPayload=false;assert.throws(()=>renewScientificCampaignTemplatesV2(missing),/explicit payload-repair/);
 const drift=fixture();drift.execution.Resources.ScientificV2ObserverWorkflow.Properties.Definition.TimeoutSeconds=9999;drift.executionHash=hash(drift.execution);assert.throws(()=>renewScientificCampaignTemplatesV2(drift),/one-field legacy defect/);
});
test('reviewed pilot migration accepts only observed task revisions and exact two image identities',()=>{
 const i:any=fixture(),images={python:'sha256:'+'d'.repeat(64),execution:'sha256:'+'e'.repeat(64)};
 const runtime=pilotRuntimeUpdate(i.execution,i.executionHash,a,i.oldPlan,images);
 i.execution=runtime.template;i.executionHash=hash(i.execution);i.pilotRuntimeMigration={pythonImageDigest:images.python,executionImageDigest:images.execution};
 for(const stage of ['generation','evaluation','training','selection','execution','reduction'] as const){
  i.plan.stages[stage].imageDigest=stage==='execution'?images.execution:images.python;
  i.plan.stages[stage].taskDefinition=i.plan.stages[stage].taskDefinition.replace(/:([1-9][0-9]*)$/,(_:string,n:string)=>':'+(Number(n)+1));
 }
 i.grant.plan.sha256=hash(i.plan);i.grant.plan.bytes=Buffer.byteLength(JSON.stringify(i.plan));
 i.grant.plan.key=`scientific-v2/launch-plans/${i.plan.campaignId}/${i.grant.plan.sha256.slice(7)}.json`;
 const r=renewScientificCampaignTemplatesV2(i);assert.equal(r.execution.Resources.ScientificV2ExecutionTask.Properties.ContainerDefinitions[0].Command[0],'--pilot-execution-v1');
 const drift=structuredClone(i);drift.plan.stages.reduction.imageDigest=images.execution;assert.throws(()=>renewScientificCampaignTemplatesV2(drift));
 const invented=structuredClone(i);invented.plan.stages.training.taskDefinition=invented.plan.stages.training.taskDefinition.replace(/:[0-9]+$/,':0');assert.throws(()=>renewScientificCampaignTemplatesV2(invented));
});
test('reviewed pilot migration rebinds a distinct campaign, configuration and 120-second plan',()=>{
 const i:any=fixture(),images={python:'sha256:'+'d'.repeat(64),execution:'sha256:'+'e'.repeat(64)},oldCampaign=i.plan.campaignId,oldConfiguration=i.plan.configurationHash;
 const runtime=pilotRuntimeUpdate(i.execution,i.executionHash,a,i.oldPlan,images);
 i.execution=runtime.template;i.executionHash=hash(i.execution);i.pilotRuntimeMigration={pythonImageDigest:images.python,executionImageDigest:images.execution};
 i.plan.campaignId='v2-pilot-fixture';i.plan.configurationHash='sha256:'+'f'.repeat(64);
 for(const stage of ['generation','evaluation','training','selection','execution','reduction'] as const){const s=i.plan.stages[stage];s.imageDigest=stage==='execution'?images.execution:images.python;s.workerSeconds=120;
  s.taskDefinition=s.taskDefinition.replace(/:([1-9][0-9]*)$/,(_:string,n:string)=>':'+(Number(n)+1));
  for(const ref of s.settings)ref.key=ref.key.replace(oldCampaign,i.plan.campaignId).replace(oldConfiguration.slice(7),i.plan.configurationHash.slice(7));}
 i.grant.campaignId=i.plan.campaignId;i.grant.configurationHash=i.plan.configurationHash;i.grant.plan.sha256=hash(i.plan);i.grant.plan.bytes=Buffer.byteLength(JSON.stringify(i.plan));
 i.grant.plan.key=`scientific-v2/launch-plans/${i.plan.campaignId}/${i.grant.plan.sha256.slice(7)}.json`;
 const r=renewScientificCampaignTemplatesV2(i);assert(r.modified.includes('ScientificV2GenerationRole'));
 const policies=JSON.stringify(r.execution.Resources.ScientificV2GenerationRole.Properties.Policies);assert(policies.includes(i.plan.campaignId));
 assert(!policies.includes(oldCampaign));assert(!policies.includes(oldConfiguration.slice(7)));
});
test('renewal rejects science, scope, permission drift, replay, expiry and version changes outside exact increment',()=>{
 const changes=[(i:any)=>{i.executionHash='sha256:'+'0'.repeat(64);},(i:any)=>{i.plan.stages.execution.workerSeconds=1;},
  (i:any)=>{i.grant.otherServicesMicroUsd++;},(i:any)=>{i.grant.deadline=i.now+10;},(i:any)=>{i.grant.controllerArn=i.grant.controllerArn.replace(/:3$/,':99');},
  (i:any)=>{i.grant.plan.version='PENDING';},(i:any)=>{i.scopeHash=JSON.parse(i.execution.Resources.ScientificV2ObserverFunction.Properties.Environment.Variables.SCIENTIFIC_OBSERVER_PINS).scopeHash;},
  (i:any)=>{i.execution.Resources.ScientificV2ControllerPolicyA.Properties.PolicyDocument.Statement.push({Effect:'Allow',Action:['iam:*'],Resource:'*'});i.executionHash=hash(i.execution);},
  (i:any)=>{i.execution.Resources.ScientificV2RenewalObserverVersion={};i.executionHash=hash(i.execution);}];
 for(const change of changes){const i=fixture();change(i);assert.throws(()=>renewScientificCampaignTemplatesV2(i));}
});
