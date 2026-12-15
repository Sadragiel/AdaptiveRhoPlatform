import test from 'node:test';import assert from 'node:assert/strict';
import {patchUpstreamValidatorV2,patchUpstreamFinalizerV2,patchUpstreamCompanionV2,patchRegisteredUpstreamHostsV2,patchRegisteredUpstreamWorkflowsV2,inspectUpstreamFunctionV2,inspectUpstreamWorkflowV2,type UpstreamScopeTargetV2} from '../lib/scientific-upstream-deployment-v2.js';
import {scientificUpstreamKinds,scientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {upstreamFixture,hash} from './fixtures/scientific-upstream.js';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {patchScientificUpstreamPoliciesV2,activateScientificUpstreamProposalV2} from '../lib/scientific-upstream-cutover-v2.js';
function snapshot(t:any,kind:string,version:string){const p=t.Resources['ScientificV2'+kind+'Function'].Properties,a='000000000000';
 return{function:{Configuration:{FunctionName:p.FunctionName,FunctionArn:`arn:aws:lambda:us-east-1:${a}:function:${p.FunctionName}:${version}`,Version:version,State:'Active',LastUpdateStatus:'Successful',
  Environment:structuredClone(p.Environment),MemorySize:p.MemorySize,Timeout:p.Timeout,Architectures:p.Architectures,EphemeralStorage:p.EphemeralStorage,LoggingConfig:p.LoggingConfig,
  Role:`arn:aws:iam::${a}:role/${p.FunctionName}`,...(p.PackageType==='Image'?{PackageType:'Image'}:{Runtime:p.Runtime,Handler:p.Handler,CodeSha256:Buffer.from(p.Code.S3Key.split('/').at(-1).replace('.zip',''),'hex').toString('base64')})},
  Code:p.PackageType==='Image'?{ResolvedImageUri:p.Code.ImageUri}:{}},concurrency:{ReservedConcurrentExecutions:0}};}
function chain(){
 const f=upstreamFixture(),target:UpstreamScopeTargetV2={account:f.profile.account,campaignId:'v2-adaptive-acceptance-20260917',configurationHash:f.profile.configurationHash,scopeHash:hash('NEW_SCOPE'),validatorImageDigest:hash('NEW_IMAGE')},
  v=patchUpstreamValidatorV2(f.b,hash(f.b),target),vs=snapshot(v.template,'Validator','19'),fin=patchUpstreamFinalizerV2(v.template,hash(v.template),target,vs.function,vs.concurrency),
  fs=snapshot(fin.template,'Finalizer','37'),comp=patchUpstreamCompanionV2(fin.template,hash(fin.template),target,fs.function,fs.concurrency,fin.versionLogicalId),
  p:ScientificUpstreamProfileV2={...f.profile,campaignId:target.campaignId,scopeHash:target.scopeHash,validator:{functionArn:vs.function.Configuration.FunctionArn,codeHash:target.validatorImageDigest},
   completion:{finalizerArn:fs.function.Configuration.FunctionArn,companionVersionArn:`arn:aws:states:us-east-1:${target.account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:73`},
   plan:{...f.profile.plan,key:f.profile.plan.key.replace(f.profile.campaignId,target.campaignId),version:'SYNTHETIC_NEW_PLAN_VERSION'}},
  codes=Object.fromEntries(scientificUpstreamKinds.map(k=>{const h=hash('ZIP_'+k).slice(7);return[k,{bucket:`cdk-hnb659fds-assets-${p.account}-us-east-1`,key:`scientific-v2/${k==='dispatcher'?'launching-dispatcher':k}/${h}.zip`,versionId:'SYNTHETIC_'+k,sha256Base64:Buffer.from(h,'hex').toString('base64')}];})) as any,
  hosts=patchRegisteredUpstreamHostsV2(comp.template,hash(comp.template),p,codes),obs:any={controller:snapshot(hosts.template,'Controller','49'),observer:snapshot(hosts.template,'Observer','53'),dispatcher:snapshot(hosts.template,'Dispatcher','59')},
  workflows=patchRegisteredUpstreamWorkflowsV2(hosts.template,hash(hosts.template),obs,hosts.versionIds);
 return{f,target,v,vs,fin,fs,comp,p,codes,hosts,obs,workflows};
}
test('five acyclic phases use actual nonconsecutive versions, preserve every old IAM/task/version resource, never activate',()=>{
 const t=chain(),phases=[t.v,t.fin,t.comp,t.hosts,t.workflows];
 assert.deepEqual(phases.map(x=>x.phase),['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows']);
 assert.deepEqual(phases.map(x=>x.added.length),[1,1,0,3,0]);assert.deepEqual(phases.map(x=>x.modified.length),[1,1,2,3,4]);
 for(const p of phases){assert.equal(p.activationAuthorized,false);assert.equal(p.launchAuthorized,false);assert.equal(p.deployable,false);assert.deepEqual(p.removed,[]);}
 const after=t.workflows.template;
 for(const[id,r]of Object.entries(t.f.b.Resources) as [string,any][])if(['AWS::IAM::Role','AWS::IAM::ManagedPolicy','AWS::IAM::Policy','AWS::ECS::TaskDefinition','AWS::Lambda::Version'].includes(r.Type))assert.deepEqual(after.Resources[id],r,id);
 for(const id of ['ScientificV2FinalizerCompanionVersion','ScientificV2ObserverWorkflowVersion','ScientificV2LaunchWorkflowVersion']){
  const v=after.Resources[id];assert.equal(v.DeletionPolicy,'Retain');assert.equal(v.UpdateReplacePolicy,'Retain');assert.match(v.Properties.Description,/^AdaptiveRhoPlatform ScientificV2/);
 }
 for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher'])assert.equal(after.Resources['ScientificV2'+kind+'Function'].Properties.ReservedConcurrentExecutions,0);
 assert.deepEqual(after.Resources.WatchdogScheduleC50FCB48,t.f.b.Resources.WatchdogScheduleC50FCB48);assert.deepEqual(after.Resources.AdaptiveGatewayAlias,t.f.b.Resources.AdaptiveGatewayAlias);
 assert(after.Resources.ScientificV2ObserverWorkflow.Properties.Definition.States.Observe.Arguments.FunctionName.includes('scientific-observer:53'));
 assert(after.Resources.ScientificV2LaunchWorkflow.Properties.Definition.States.LaunchFirst.Arguments.FunctionName.includes('scientific-controller:49'));
 assert.deepEqual(t.comp.retainedVersionReplacements,['ScientificV2FinalizerCompanionVersion']);
 assert.deepEqual(t.workflows.retainedVersionReplacements,['ScientificV2ObserverWorkflowVersion','ScientificV2LaunchWorkflowVersion']);
});
test('exact function readback rejects wrong code/env/role/version/resources/concurrency; no synthetic version increment',()=>{
 const t=chain(),kind='Controller',o=t.obs.controller;assert.equal(inspectUpstreamFunctionV2(t.hosts.template,kind,o.function,o.concurrency).version,'49');
 for(const edit of [(c:any)=>c.FunctionArn+='9',(c:any)=>c.Role+='wrong',(c:any)=>c.CodeSha256='wrong',(c:any)=>c.State='Failed',
  (c:any)=>c.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE='{}',(c:any)=>c.Timeout=31,(c:any)=>c.LoggingConfig.LogGroup='other']){
  const bad=structuredClone(o.function);edit(bad.Configuration);assert.throws(()=>inspectUpstreamFunctionV2(t.hosts.template,kind,bad,o.concurrency));}
 assert.throws(()=>inspectUpstreamFunctionV2(t.hosts.template,kind,o.function,{ReservedConcurrentExecutions:1}));
});
test('workflow readback binds physical qualified version plus full definition/logging/role',()=>{
 const t=chain(),id='ScientificV2FinalizerCompanion',arn=t.p.completion.companionVersionArn,
 actual={stateMachineArn:arn,type:'STANDARD',status:'ACTIVE',roleArn:`arn:aws:iam::${t.p.account}:role/adaptive-rho-dev-scientific-finalizer-companion`,
   definition:JSON.stringify(t.comp.template.Resources[id].Properties.Definition),loggingConfiguration:{level:'OFF',includeExecutionData:false},tracingConfiguration:{enabled:false}};
 assert.equal(inspectUpstreamWorkflowV2(t.comp.template,id,arn,actual,t.p.account).workflowVersionArn,arn);
 const durable=structuredClone(actual);durable.definition=JSON.parse(actual.definition);
 assert.equal(inspectUpstreamWorkflowV2(t.comp.template,id,arn,durable,t.p.account).workflowVersionArn,arn);
 for(const edit of [(v:any)=>v.type='EXPRESS',(v:any)=>v.stateMachineArn+='9',(v:any)=>v.definition='{}',(v:any)=>v.roleArn+='other',(v:any)=>v.loggingConfiguration.level='ALL']){
  const bad=structuredClone(actual);edit(bad);assert.throws(()=>inspectUpstreamWorkflowV2(t.comp.template,id,arn,bad,t.p.account));}
});
test('phase replays, foreign target, reused scope/image, corrupt receipts and missing version references fail closed',()=>{
 const t=chain();assert.throws(()=>patchUpstreamValidatorV2(t.f.b,hash('wrong'),t.target));
 assert.throws(()=>patchUpstreamValidatorV2(t.v.template,hash(t.v.template),t.target));
 assert.throws(()=>patchUpstreamFinalizerV2(t.fin.template,hash(t.fin.template),t.target,t.vs.function,t.vs.concurrency));
 assert.throws(()=>patchUpstreamCompanionV2(t.fin.template,hash(t.fin.template),t.target,t.fs.function,t.fs.concurrency,'AbsentVersion'));
 assert.throws(()=>patchRegisteredUpstreamHostsV2(t.hosts.template,hash(t.hosts.template),t.p,t.codes));
 for(const edit of [(c:any)=>c.controller.versionId='null',(c:any)=>c.observer.bucket='foreign',(c:any)=>c.dispatcher.key='foreign',(c:any)=>c.controller.sha256Base64='bad']){
  const bad=structuredClone(t.codes);edit(bad);assert.throws(()=>patchRegisteredUpstreamHostsV2(t.comp.template,hash(t.comp.template),t.p,bad));}
 assert.throws(()=>patchRegisteredUpstreamWorkflowsV2(t.hosts.template,hash(t.hosts.template),t.obs,{...t.hosts.versionIds,observer:'absent'}));
 const drift=structuredClone(t.hosts.template);drift.Resources.ScientificV2ObserverWorkflowVersion.DeletionPolicy='Delete';
 assert.throws(()=>patchRegisteredUpstreamWorkflowsV2(drift,hash(drift),t.obs,t.hosts.versionIds));
});
function policyFixture(){const t=chain(),b=structuredClone(t.workflows.template),p=structuredClone(t.p),binding=structuredClone(t.f.binding),
 plan=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/publication/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',p.account).replaceAll(t.f.profile.campaignId,p.campaignId));
 p.plan.sha256=hash(plan);p.plan.bytes=Buffer.byteLength(JSON.stringify(plan));p.plan.key=`scientific-v2/launch-plans/${p.campaignId}/${p.plan.sha256.slice(7)}.json`;
 binding.profileHash=hash(p);binding.launch.campaignId=p.campaignId;binding.launch.plan=structuredClone(p.plan);binding.launch.controllerArn=t.obs.controller.function.Configuration.FunctionArn;
 binding.launch.observerPlan.functionArn=t.obs.observer.function.Configuration.FunctionArn;binding.launch.observerPlan.workflowVersionArn=binding.launch.observerPlan.workflowVersionArn.replace(/:[0-9]+$/,':71');
 binding.launch.workflowArn=binding.launch.workflowArn.replace(/:[0-9]+$/,':67');binding.dispatcher.dispatcherArn=t.obs.dispatcher.function.Configuration.FunctionArn;
 Object.assign(binding.dispatcher.observer,{campaignId:p.campaignId,scopeHash:p.scopeHash,pin:p.validator,completion:p.completion,observerPlan:structuredClone(binding.launch.observerPlan)});
 for(const k of scientificUpstreamKinds)b.Resources['ScientificV2'+k[0].toUpperCase()+k.slice(1)+'Function'].Properties.Environment={Variables:{SCIENTIFIC_UPSTREAM_PROFILE:JSON.stringify(p),SCIENTIFIC_UPSTREAM_PROFILE_HASH:hash(p)}};
 return{t,b,p,binding,plan};}
test('upstream scoped cutover modifies exactly thirteen IAM documents, leaves five functions disabled and old task/version resources untouched',()=>{
 const f=policyFixture(),r=patchScientificUpstreamPoliciesV2(f.b,hash(f.b),f.t.f.b,hash(f.t.f.b),f.p,f.binding,f.plan);
 assert.equal(r.modified.length,13);assert.deepEqual(r.added,[]);assert.deepEqual(r.removed,[]);assert.equal(r.allUpstreamFunctionsDisabled,true);
 for(const [id,v]of Object.entries(f.b.Resources))if(!r.modified.includes(id))assert.deepEqual(r.template.Resources[id],v,id);
 for(const id of r.modified){assert(!JSON.stringify(r.template.Resources[id]).includes(f.t.f.profile.campaignId),id);
  if(r.template.Resources[id].Type==='AWS::IAM::Role')assert.deepEqual(r.template.Resources[id].Properties.AssumeRolePolicyDocument,f.b.Resources[id].Properties.AssumeRolePolicyDocument);}
 assert.deepEqual(r.possibleRetainedTaskRevisions,['ScientificV2GenerationTask','ScientificV2EvaluationTask','ScientificV2TrainingTask','ScientificV2SelectionTask']);
 assert.equal(r.activationAuthorized,false);assert.equal(r.deployable,false);
 assert.throws(()=>patchScientificUpstreamPoliciesV2(r.template,hash(r.template),f.t.f.b,hash(f.t.f.b),f.p,f.binding,f.plan));
});
for(const kind of ['original','baseline','role','active','profile','scope','workflow','plan'])test('upstream IAM cutover refuses '+kind,()=>{
 const f=policyFixture();let pin=hash(f.b),op=hash(f.t.f.b);
 if(kind==='original')op=hash('bad');if(kind==='baseline')pin=hash('bad');
 if(kind==='role')f.b.Resources.ScientificV2ObserverRole.Properties.Policies[0].PolicyDocument.Statement=[];
 if(kind==='active')f.b.Resources.ScientificV2ControllerFunction.Properties.ReservedConcurrentExecutions=1;
 if(kind==='profile')f.b.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH=hash('bad');
 if(kind==='scope')f.b.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH=hash('bad');
 if(kind==='workflow')f.b.Resources.ScientificV2LaunchWorkflow.Properties.Definition={};if(kind==='plan')f.plan.campaignId='v2-other';
 if(kind!=='baseline')pin=hash(f.b);assert.throws(()=>patchScientificUpstreamPoliciesV2(f.b,pin,f.t.f.b,op,f.p,f.binding,f.plan));
});
test('activation proposal changes only five concurrency values after exact version and sealed registry checks',()=>{
 const f=policyFixture(),b=patchScientificUpstreamPoliciesV2(f.b,hash(f.b),f.t.f.b,hash(f.t.f.b),f.p,f.binding,f.plan).template,
  row=scientificUpstreamRegistryItemV2(f.p,f.binding),o={Validator:snapshot(b,'Validator','19'),Finalizer:snapshot(b,'Finalizer','37'),Controller:snapshot(b,'Controller','49'),Observer:snapshot(b,'Observer','53'),Dispatcher:snapshot(b,'Dispatcher','59')},
  r=activateScientificUpstreamProposalV2(b,hash(b),f.p,row,o);
 assert.equal(r.modified.length,5);for(const[id,v]of Object.entries(b.Resources)as[string,any][]){
  if(r.modified.includes(id))assert.deepEqual(r.template.Resources[id],{...v,Properties:{...v.Properties,ReservedConcurrentExecutions:1}});else assert.deepEqual(r.template.Resources[id],v);}
 assert.equal(r.deployable,false);assert.equal(r.launchAuthorized,false);
 assert.throws(()=>activateScientificUpstreamProposalV2(b,hash(b),f.p,undefined,o));
 assert.throws(()=>activateScientificUpstreamProposalV2(b,hash(b),f.p,row,{...o,Controller:snapshot(b,'Controller','50')}));
 assert.throws(()=>activateScientificUpstreamProposalV2(r.template,hash(r.template),f.p,row,o));
});
