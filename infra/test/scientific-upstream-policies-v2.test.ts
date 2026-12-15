import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {assertResearchFastPathRuntimeIam} from '../lib/research-fast-path-runtime-iam.js';
import {upstreamFixture,hash} from './fixtures/scientific-upstream.js';
import type {ScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
function fixture(){const f=upstreamFixture(),plan=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/publication/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 // Redaction changes bytes, so rebind local-only plan digest/size explicitly.
 f.profile.plan.sha256=hash(plan);f.profile.plan.bytes=Buffer.byteLength(JSON.stringify(plan));f.profile.plan.key=`scientific-v2/launch-plans/${f.profile.campaignId}/${f.profile.plan.sha256.slice(7)}.json`;
 f.binding.launch.plan=structuredClone(f.profile.plan);f.binding.profileHash=hash(f.profile);
 return{...f,plan};}
test('upstream policy grants four starts/queues/roles only, no legacy collector or execution/reduction access',()=>{
 const f=fixture(),p=scientificUpstreamPoliciesV2(f.profile,f.binding,f.plan),starts=p.controller.Statement.find((s:any)=>s.Action.includes('ecs:RunTask'));
 assert.equal(starts.Resource.length,4);assert(starts.Resource.every((r:string)=>!/scientific-(execution|reduction):/.test(r)));
 assert.equal(p.dispatcher.Statement.find((s:any)=>s.Action.includes('sqs:SendMessage')).Resource.length,4);
 assert(!p.controller.Statement.some((s:any)=>s.Action.includes('s3:PutObject')));
 for(const role of ['controller','dispatcher','observer'] as const){const doc=JSON.stringify(p[role]);
  assert(!/scientific-v2-(execution|reduction)"/.test(doc));assert(!/jobs\/v2\/(execution|reduction)\//.test(doc));
  assert(!/#(execution|reduction)"/.test(doc));assert(!/scientific-(execution|reduction)-v2"/.test(doc));
  const registry=p[role].Statement.find((s:any)=>s.Sid==='ReadSealedUpstreamRouting');assert.deepEqual(registry.Action,['dynamodb:GetItem']);
  assert.deepEqual(registry.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],[`SCIENTIFIC_UPSTREAM_RUNTIME#${f.profile.campaignId}`]);
  assert(!doc.includes('MONTH#'));assert(!doc.includes('DeleteItem'));}
 assert.equal(p.controllerParts.length,2);assert(p.controllerParts.every(part=>JSON.stringify(part).length<=6144));
 assert.equal(p.controllerParts.flatMap(part=>part.Statement).length,p.controller.Statement.length);
 assert.deepEqual(p.registration.Statement[0].Action,['dynamodb:GetItem','dynamodb:PutItem']);
 assert.equal(p.deployable,false);assert.equal(p.launchAuthorized,false);
});
test('unchanged grant partitions remain read/condition-only and registration is never in runtime permissions',()=>{
 const f=fixture(),p=scientificUpstreamPoliciesV2(f.profile,f.binding,f.plan);
 for(const role of ['controller','dispatcher','observer'] as const)for(const s of p[role].Statement){const keys=s.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys']??[];
  if(keys.some((k:string)=>k.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')))assert(s.Action.every((a:string)=>['dynamodb:GetItem','dynamodb:ConditionCheckItem'].includes(a)));
  if(keys.some((k:string)=>k.includes('_GRANT#'))&&s.Action.includes('dynamodb:PutItem')){
   assert(['AdmitBoundObserverStartTransaction','AdmitBoundFinalizerCompanionTransaction'].includes(s.Sid));
   assert.equal(s.Condition.StringEquals['dynamodb:EnclosingOperation'],'TransactWriteItems');
   assert(keys.includes(`SCIENTIFIC_CAMPAIGN#${f.profile.campaignId}`));
   assert(keys.every((k:string)=>!k.includes('*')&&!k.includes('v2-other')));
  }}
 assert(p.dispatcher.Statement.some((s:any)=>s.Action.includes('states:StartExecution')));
 assert(!p.observer.Statement.some((s:any)=>s.Action.includes('ecs:RunTask')));
 assert.deepEqual(p.launchWorkflow.Statement[0].Resource,f.binding.launch.controllerArn);
});
test('qualified observer transactions require exact campaign-bound multi-key context',()=>{
 const f=fixture(),p=scientificUpstreamPoliciesV2(f.profile,f.binding,f.plan),campaign=`SCIENTIFIC_CAMPAIGN#${f.profile.campaignId}`,
  observer=`SCIENTIFIC_OBSERVER_GRANT#${f.profile.campaignId}`,validator=`SCIENTIFIC_VALIDATOR_GRANT#${f.profile.campaignId}`;
 for(const [policy,sid,leadingKeys] of [[p.dispatcher,'AdmitBoundObserverStartTransaction',[campaign,observer,validator]],
  [p.observer,'AdmitBoundFinalizerCompanionTransaction',[campaign,validator]]] as const){
  const transaction=policy.Statement.find((s:any)=>s.Sid===sid)!;
  assert.deepEqual(transaction.Action,['dynamodb:PutItem']);
  assert.equal(transaction.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');
  assert.equal(transaction.Condition.StringEquals['dynamodb:EnclosingOperation'],'TransactWriteItems');
  assert.equal(transaction.Condition.Null['dynamodb:LeadingKeys'],'false');
  assert.deepEqual(transaction.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],leadingKeys);
  assert(!leadingKeys.some((k:string)=>k.includes('*')||k.includes('v2-other')));
  const admits=(operation:string|undefined,requestKeys:string[]|undefined)=>operation==='TransactWriteItems'&&
   Array.isArray(requestKeys)&&requestKeys.length>0&&requestKeys.every(key=>leadingKeys.includes(key));
  assert.equal(admits('TransactWriteItems',[...leadingKeys]),true,'exact combined transaction must be admitted');
  assert.equal(admits(undefined,[...leadingKeys]),false,'standalone PutItem must remain denied');
  assert.equal(admits('BatchWriteItem',[...leadingKeys]),false,'wrong enclosing operation must remain denied');
  assert.equal(admits('TransactWriteItems',[...leadingKeys,'SCIENTIFIC_CAMPAIGN#v2-other']),false,'foreign campaign must remain denied');
  assert.equal(admits('TransactWriteItems',[...leadingKeys,'SCIENTIFIC_VALIDATOR_GRANT#v2-other']),false,'foreign grant must remain denied');
 }
});
test('mismatched plan, profile or binding cannot generate permissions',()=>{
 const f=fixture();assert.throws(()=>scientificUpstreamPoliciesV2(f.profile,f.binding,{...f.plan,campaignId:'v2-other'}));
 assert.throws(()=>scientificUpstreamPoliciesV2({...f.profile,campaignId:'v2-other'},f.binding,f.plan));
 assert.throws(()=>scientificUpstreamPoliciesV2(f.profile,{...f.binding,profileHash:hash('wrong')},f.plan));
});
test('paid-run gate accepts only the complete exact runtime IAM set',()=>{
 const f=fixture(),p=scientificUpstreamPoliciesV2(f.profile,f.binding,f.plan),template={Resources:{
  ScientificV2DispatcherRole:{Properties:{Policies:[{PolicyName:'ScopedScientificObservation',PolicyDocument:p.dispatcher}]}},
  ScientificV2ObserverRole:{Properties:{Policies:[{PolicyName:'ScopedScientificObservation',PolicyDocument:p.observer}]}},
  ScientificV2ObserverWorkflowRole:{Properties:{Policies:[{PolicyName:'InvokePinnedObserver',PolicyDocument:p.observerWorkflow}]}},
  ScientificV2LaunchWorkflowRole:{Properties:{Policies:[{PolicyName:'BoundedScientificLaunch',PolicyDocument:p.launchWorkflow}]}},
  ScientificV2ControllerPolicyA:{Properties:{PolicyDocument:p.controllerParts[0]}},
  ScientificV2ControllerPolicyB:{Properties:{PolicyDocument:p.controllerParts[1]}},
 }};
 assert.equal(assertResearchFastPathRuntimeIam(template,p).verified.length,6);
 const stale=structuredClone(template),routing=stale.Resources.ScientificV2DispatcherRole.Properties.Policies[0].PolicyDocument.Statement
  .find((row:any)=>row.Sid==='ReadSealedUpstreamRouting');
 routing.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys']=['SCIENTIFIC_UPSTREAM_RUNTIME#v2-stale'];
 assert.throws(()=>assertResearchFastPathRuntimeIam(stale,p),/dispatcher runtime IAM/);
});


test('guarded pilot authorizes only exact six-stage task versions and the execution collector prefix',()=>{
 const f=fixture(),campaign='v2-pilot-policy-fixture';
 const legacy=f.profile.campaignId,configurationHash=f.profile.configurationHash;
 const updateCampaign=<T>(value:T):T=>JSON.parse(JSON.stringify(value).replaceAll(legacy,campaign));
 const plan=updateCampaign(f.plan);
 const timing={campaign,configurationHash,unitsPerShard:44,unitSeconds:120,workerSeconds:6000,
  workerPreparationAndPublicationSeconds:720,executionCollectionWaitSeconds:140,executionLaunchWorkflowSeconds:6600,
  executionWaitSeconds:110,executionObserverSeconds:6800,executionParentSeconds:7000,parentSeconds:11800};
 const pilotTiming={version:'14B.pilot-timing.3',timing} as const;
 plan.pilotTiming=pilotTiming;
 plan.stages.execution.workerSeconds=6000;
 const sha256=hash(plan);
 const profile:ScientificUpstreamProfileV2={...updateCampaign(f.profile),schemaVersion:'14B.scientific-upstream-profile.2',pilotTiming,
  plan:{...f.profile.plan,sha256,bytes:Buffer.byteLength(JSON.stringify(plan)),
   key:`scientific-v2/launch-plans/${campaign}/${sha256.slice(7)}.json`}};
 const binding=updateCampaign(f.binding);
 binding.profileHash=hash(profile);
 binding.launch.plan=profile.plan;
 const permissions=scientificUpstreamPoliciesV2(profile,binding,plan);
 const statements=permissions.controller.Statement;
 assert.deepEqual(statements.find((s:any)=>s.Action.includes('ecs:RunTask')).Resource,
  Object.values(plan.stages).map((s:any)=>s.taskDefinition));
 const output=`arn:aws:s3:::adaptive-rho-dev-artifacts-${profile.account}-us-east-1/jobs/v2/execution/${campaign}/${configurationHash.slice(7)}`;
 assert.deepEqual(statements.filter((s:any)=>s.Action.includes('s3:PutObject')).map((s:any)=>s.Resource),
  [[output+'/manifest.json',output+'/objects/*']]);
 const queues=permissions.dispatcher.Statement.find((s:any)=>s.Action.includes('sqs:SendMessage')).Resource;
 assert.equal(queues.length,6);
 assert(queues.every((q:string)=>!q.includes('*')));
 assert(permissions.observer.Statement.some((s:any)=>s.Action.includes('s3:GetObjectVersion')&&
  s.Resource.some((r:string)=>r.includes('/reduction/'+campaign+'/'))));
 assert(permissions.controllerParts.every(document=>JSON.stringify(document).length<=6144));
 assert.throws(()=>scientificUpstreamPoliciesV2(profile,binding,{...plan,pilotTiming:undefined}),/differs from funded pilot timing/);
 assert.throws(()=>scientificUpstreamPoliciesV2(profile,binding,{...plan,campaignId:'v2-foreign'}),/launch plan|campaign|timing/);
});
