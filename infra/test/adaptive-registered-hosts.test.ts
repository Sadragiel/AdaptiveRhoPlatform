import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {build} from 'esbuild';
import {GetCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {RunTaskCommand,StopTaskCommand} from '@aws-sdk/client-ecs';
import {ListObjectsV2Command,PutObjectCommand} from '@aws-sdk/client-s3';
import {AdaptiveRegisteredHostStageError,adaptiveRegisteredHostFailureMarker,parseAdaptiveRegistryProfile,parseAdaptiveRegistryDeployment,adaptiveRegistryDeployment,registeredAdaptiveDispatch,boundedRegisteredClient,preRegistryWatchdogTick,propagateRegisteredParentStop,type AdaptiveRegistryProfile} from '../lib/adaptive-registered-hosts.js';
import {parseAdaptiveRuntimePackage,tokenFreeAdaptiveWork} from '../lib/adaptive-runtime-registry.js';
import {admissionFixture,encode,hash,signal} from './fixtures/adaptive-admission.js';
const fixture=admissionFixture();
test('registered host diagnostic marker exposes only an enumerated trusted stage',()=>{
 assert.equal(adaptiveRegisteredHostFailureMarker(new AdaptiveRegisteredHostStageError('WATCHDOG_PRE_REGISTRY')),'ADAPTIVE_HOST_FAILED:WATCHDOG_PRE_REGISTRY');
 for(const code of ['REGISTERED_IDENTITY','REGISTERED_EVENT','REGISTERED_REGISTRY','REGISTERED_BINDING'] as const)
  assert.equal(adaptiveRegisteredHostFailureMarker(new AdaptiveRegisteredHostStageError(code)),'ADAPTIVE_HOST_FAILED:'+code);
 assert.equal(adaptiveRegisteredHostFailureMarker(Error('SECRET_ACCESS_KEY=must-not-leak')),'ADAPTIVE_HOST_FAILED');
});
async function setup(){
 const f=await fixture,spec=f.input.specification,p:AdaptiveRegistryProfile={schemaVersion:'14B.adaptive-registry-profile.1',parentCampaign:f.binding.parentCampaign,adaptiveCampaign:f.binding.adaptiveCampaign,
  runtime:structuredClone(spec.runtime),runtimeInventoryHash:spec.runtimeInventoryHash,validatorSourceHash:spec.validatorSourceHash,executionEnvironment:'local-simulation',
  controller:{...spec.controller},gateway:{...spec.gateway},watchdog:{functionVersion:spec.watchdog.functionVersion}};
 const pack={schemaVersion:'14B.adaptive-runtime-package.1',prepared:f.prepared,bindingRaw:f.input.bindingRaw,work:tokenFreeAdaptiveWork(f.input.body),options:f.input.options,
  completionFunctionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1'};
 const expectedParent=p.parentCampaign,loaded={...parseAdaptiveRuntimePackage(encode(pack)),registryVersion:'14B.adaptive-runtime-binding.1' as const,
  registryHash:hash('registry'),packageHash:hash(pack)},effects={loads:0,calls:0},
  registry={load:async(parent:string)=>{assert.equal(parent,expectedParent);effects.loads++;return loaded;},loadOptional:async(parent:string)=>{assert.equal(parent,expectedParent);effects.loads++;return loaded as typeof loaded|null;}};
 const context={invokedFunctionArn:loaded.controller.functionArn,functionVersion:'1',awsRequestId:'11111111-1111-4111-8111-111111111111'},
  event={schemaVersion:'14B.adaptive-tick-request.1',executionArn:loaded.controller.executionArn,sequence:0};
 return{f,p,loaded,effects,registry,context,event,effect:async()=>{effects.calls++;return {ok:true};}};
}
test('registered controller selects only installed parent and immutable exact runtime',async()=>{
 const f=await setup();const handler=registeredAdaptiveDispatch('controller',f.p,f.registry,f.effect,()=>1001000);
 assert.deepEqual(await handler(f.event,f.context,signal),{ok:true});assert.deepEqual(f.effects,{loads:1,calls:1});
 f.p.parentCampaign='v2-mutated';await handler(f.event,f.context,signal);assert.equal(f.effects.calls,2);
});
test('profile is closed, compact and hash pinned',async()=>{
 const f=await setup();assert.deepEqual(parseAdaptiveRegistryProfile(encode(f.p),hash(f.p)),f.p);
 assert.throws(()=>parseAdaptiveRegistryProfile(encode(f.p),hash({})));
 for(const change of [{extra:true},{parentCampaign:'foreign'},{executionEnvironment:'test'},{runtimeInventoryHash:'latest'},{controller:{...f.p.controller,functionVersion:'$LATEST'}},
  {gateway:{...f.p.gateway,roleId:'unknown'}},{watchdog:{functionVersion:'0'}}]){const p={...f.p,...change};assert.throws(()=>parseAdaptiveRegistryProfile(encode(p),hash(p)));}
});
test('foreign invocation/input cannot incur a registry read',async()=>{
 const f=await setup(),handler=registeredAdaptiveDispatch('controller',f.p,f.registry,f.effect);
 for(const event of [{...f.event,sequence:128},{...f.event,executionArn:f.event.executionArn+'x'},{...f.event,locator:'s3://foreign'}])await assert.rejects(handler(event,f.context,signal));
 await assert.rejects(handler(f.event,{...f.context,functionVersion:'2'},signal));await assert.rejects(handler(f.event,{...f.context,awsRequestId:'untrusted'},signal));
 assert.deepEqual(f.effects,{loads:0,calls:0});
});
for(const field of ['environment','runtime','version','gateway','watchdog','inventory','parent'])test('registered host rejects drift: '+field,async()=>{
 const f=await setup(),r=f.loaded;
 if(field==='environment')r.binding={...r.binding,executionEnvironment:'aws'};
 if(field==='runtime')r.controller.runtime={...r.controller.runtime,taskSeconds:2};
 if(field==='version')r.controller.functionVersion='2';
 if(field==='gateway')r.gateway.identity.urlDomain='other.lambda-url.us-east-1.on.aws';
 if(field==='watchdog')r.watchdog.campaigns=[];
 if(field==='inventory')r.binding={...r.binding,runtimeInventoryHash:hash('changed')};
 if(field==='parent')r.binding={...r.binding,parentCampaign:'v2-other'};
 await assert.rejects(registeredAdaptiveDispatch('controller',f.p,f.registry,f.effect)(f.event,f.context,signal));assert.equal(f.effects.calls,0);
});
test('gateway IAM identity and campaign are authenticated before registry read',async()=>{
 const f=await setup(),gateway=f.loaded.gateway.identity,task='a'.repeat(32),context={invokedFunctionArn:gateway.functionAliasArn,functionVersion:'1'},
  event={version:'2.0',routeKey:'$default',rawPath:'/',rawQueryString:'',isBase64Encoded:false,requestContext:{domainName:gateway.urlDomain,accountId:'000000000000',timeEpoch:1001000,
   http:{method:'POST',path:'/'},authorizer:{iam:{accountId:'000000000000',userArn:'arn:aws:sts::000000000000:assumed-role/adaptive-rho-dev-adaptive-worker/'+task,userId:gateway.roleId+':'+task}}},
   body:encode({schemaVersion:'14B.adaptive-readiness-request.1',campaign:f.p.adaptiveCampaign,token:'11111111-1111-4111-8111-111111111111',dispatchHash:hash('dispatch'),operation:'ready'})};
 const handler=registeredAdaptiveDispatch('gateway',f.p,f.registry,f.effect,()=>1001000);
 await handler(event,context,signal);assert.equal(f.effects.calls,1);
 await assert.rejects(handler({...event,requestContext:{...event.requestContext,authorizer:{}}},context,signal));
 await assert.rejects(handler({...event,body:encode({...JSON.parse(event.body),campaign:'foreign'})},context,signal));assert.equal(f.effects.loads,1);
});
test('watchdog absence alone selects pre-registry service; denied/corrupt loads never fall back',async()=>{
 const f=await setup(),event={schemaVersion:'14B.adaptive-watchdog-request.1'},context={invokedFunctionArn:f.loaded.watchdog.functionArn,functionVersion:'1'};
 f.registry.loadOptional=async()=>null;let absent=0;
 const handler=registeredAdaptiveDispatch('watchdog',f.p,f.registry,async loaded=>{assert.equal(loaded,null);absent++;});
 await handler(event,context,signal);assert.equal(absent,1);
 for(const name of ['AccessDeniedException','CorruptRegistry']){f.registry.loadOptional=async()=>{throw Object.assign(Error('refused'),{name});};
  await assert.rejects(handler(event,context,signal),(error:any)=>error instanceof AdaptiveRegisteredHostStageError&&error.code==='REGISTERED_REGISTRY');}
 assert.equal(absent,1);
});
test('registered dispatch diagnostics distinguish identity, event, registry and binding without leaking causes',async()=>{
 const f=await setup(),event={schemaVersion:'14B.adaptive-watchdog-request.1'},context={invokedFunctionArn:f.loaded.watchdog.functionArn,functionVersion:'1'},
  expect=async(code:string,operation:Promise<unknown>)=>assert.rejects(operation,(error:any)=>error instanceof AdaptiveRegisteredHostStageError&&error.code===code&&error.message==='adaptive registered host stage failed');
 const handler=registeredAdaptiveDispatch('watchdog',adaptiveRegistryDeployment(f.p),f.registry,f.effect);
 await expect('REGISTERED_IDENTITY',handler(event,{...context,invokedFunctionArn:context.invokedFunctionArn.replace(/:1$/,':2')},signal));
 await expect('REGISTERED_EVENT',handler({schemaVersion:'14B.adaptive-watchdog-request.1',extra:true},context,signal));
 f.registry.loadOptional=async()=>{throw Error('SECRET_REGISTRY_LOCATOR');};
 await expect('REGISTERED_REGISTRY',handler(event,context,signal));
 f.registry.loadOptional=async()=>({...f.loaded,watchdog:{...f.loaded.watchdog,campaigns:[]}});
 await expect('REGISTERED_BINDING',handler(event,context,signal));
 assert.equal(f.effects.calls,0);
});
test('shared SDK caps and least-capability command sets refuse launch outside controller',async()=>{
 const source:any={config:{},send:async()=>({})},budget={remaining:3,denied:false};
 for(const role of ['gateway','watchdog'] as const){const c=boundedRegisteredClient(source,role,'ecs',signal,budget);await assert.rejects(c.send(new RunTaskCommand({taskDefinition:'test'})));}
 const s3=boundedRegisteredClient(source,'gateway','s3',signal,budget);await assert.rejects(s3.send(new PutObjectCommand({Bucket:'test',Key:'x'})));
 assert.equal(budget.remaining,3);const ecs=boundedRegisteredClient(source,'watchdog','ecs',signal,budget);await ecs.send(new StopTaskCommand({task:'test'}));assert.equal(budget.remaining,2);
 source.send=async()=>{throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};await assert.rejects(ecs.send(new StopTaskCommand({task:'test'})));
 const db=boundedRegisteredClient(source,'watchdog','db',signal,budget);await assert.rejects(db.send(new GetCommand({TableName:'test',Key:{}})),/boundary/);assert.equal(budget.remaining,0);
});
test('registered controller and ingress hosts refuse unversioned result listing',async()=>{
 const seen:any[]=[],source={config:{},send:async(command:unknown)=>{seen.push(command);return{};}};
 const budget={remaining:2,denied:false};
 const list=new ListObjectsV2Command({Bucket:'fixture',Prefix:'adaptive/campaign/initial/results/token/',MaxKeys:2});
 for(const role of ['controller','gateway','watchdog'] as const)
  await assert.rejects(boundedRegisteredClient(source,role,'s3',signal,budget).send(list),/SDK boundary refused/);
 assert.deepEqual(seen,[]);assert.equal(budget.remaining,2);
});
test('command authorization uses exact SDK prototypes, not mutable or bundled constructor names',async()=>{
 const calls:any[]=[],source:any={config:{},send:async(command:any)=>{calls.push(command);return{};}},budget={remaining:3,denied:false},
  client=boundedRegisteredClient(source,'watchdog','db',signal,budget),get=new GetCommand({TableName:'test',Key:{pk:'x'}});
 Object.defineProperty(get.constructor,'name',{value:'BundledGetCommand15',configurable:true});
 await client.send(get);assert.equal(calls.length,1);assert.equal(budget.remaining,2);
 const ExactNamedLookalike=class GetCommand{};await assert.rejects(client.send(new ExactNamedLookalike()),/boundary/);
 class DerivedUpdate extends UpdateCommand{};await assert.rejects(client.send(new DerivedUpdate({TableName:'test',Key:{pk:'x'},UpdateExpression:'SET #x=:x'})),/boundary/);
 assert.equal(calls.length,1);assert.equal(budget.remaining,2);
});
test('actual minified esbuild bundle retains exact command authorization',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'adaptive-registered-bundle-'));
 try{
  const outfile=join(dir,'bundle.cjs'),resolveDir=resolve(__dirname,'..');
  const contents=`import {GetCommand} from '@aws-sdk/lib-dynamodb';import {boundedRegisteredClient} from './lib/adaptive-registered-hosts.ts';
export async function verify(){const calls=[];const source={config:{},send:async command=>{calls.push(command);return{};}};
const budget={remaining:2,denied:false},signal=new AbortController().signal,client=boundedRegisteredClient(source,'watchdog','db',signal,budget),command=new GetCommand({TableName:'test',Key:{pk:'x'}});
const bundledName=command.constructor.name;await client.send(command);const Fake=class GetCommand{};let rejected=false;try{await client.send(new Fake())}catch{rejected=true}
return{bundledName,calls:calls.length,remaining:budget.remaining,rejected};}`;
  await build({stdin:{contents,resolveDir,sourcefile:'adaptive-registered-bundle-entry.ts'},outfile,bundle:true,platform:'node',target:'node22',format:'cjs',minifyIdentifiers:true,legalComments:'none'});
  const bundled=createRequire(__filename)(outfile),result=await bundled.verify();
  assert.notEqual(result.bundledName,'GetCommand');assert.deepEqual(result,{bundledName:result.bundledName,calls:1,remaining:1,rejected:true});
  assert.match(await readFile(outfile,'utf8'),/registered host SDK boundary refused/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
function emptyWatchdog(){const writes:any[]=[],config={region:async()=>'us-east-1',maxAttempts:async()=>1};
 const db:any={config,send:async(c:any)=>{if(c.constructor.name==='UpdateCommand')writes.push(c);return {Items:[]};}},ecs:any={config,send:async()=>({taskArns:[]})};return{db,ecs,writes};}
test('pre-registry watchdog preserves legacy health but removes adaptive readiness',async()=>{
 const f=await setup(),x=emptyWatchdog(),result=await preRegistryWatchdogTick(x.db,x.ecs,f.p.runtime.cluster,1000,signal);
 assert.equal(result.adaptiveReady,false);assert.equal(x.writes.length,1);assert.match(x.writes[0].input.UpdateExpression,/REMOVE adaptive_last_success, adaptive_version, adaptive_scope_hash/);
});
test('pre-registry accepts lingering ECS STOPPED tasks only with the exact durable stopped owner',async()=>{
 const f=await setup(),cluster=f.p.runtime.cluster,taskArn=cluster.replace(':cluster/',':task/')+'/'+'a'.repeat(32);
 for(const kind of ['settled','unreleased','missing','foreign','running']){
  const x=emptyWatchdog(),epoch='prior-epoch',attempt='prior-attempt',planHash=hash('prior-plan'),campaign='prior-campaign';
  const state={SchemaVersion:'14B.adaptive-session.2',Campaign:{Boundary:{Plan:{CampaignId:campaign}},
   Starts:[{Token:attempt,EpochId:epoch,PlanHash:planHash,Fence:1,TaskStopped:kind!=='unreleased'}]},
   Tasks:[{Token:attempt,Fence:1,TaskId:kind==='foreign'?taskArn.replace(/a+$/,'b'.repeat(32)):taskArn}]};
  const row={pk:'ADAPTIVE_CAMPAIGN#'+campaign,sk:'SESSION',version:'14B.adaptive-store.1',canonical:encode(state),digest:hash(state)};
  x.db.send=async(c:any)=>{
   if(c.constructor.name==='UpdateCommand'){x.writes.push(c);return{};}
   if(c.input?.ExpressionAttributeValues?.[':prefix']==='ADAPTIVE_CAMPAIGN#')return {Items:kind==='missing'?[]:[row]};
   return {Items:[]};
  };
  x.ecs.send=async(c:any)=>{
   if(c.constructor.name==='ListTasksCommand')return {taskArns:[taskArn]};
   assert.equal(c.constructor.name,'DescribeTasksCommand');
   return {tasks:[{taskArn,clusterArn:cluster,taskDefinitionArn:f.p.runtime.taskDefinition,stoppedAt:new Date(980000),
    lastStatus:kind==='running'?'RUNNING':'STOPPED',tags:Object.entries({AdaptiveCampaignId:campaign,AdaptiveAttemptId:attempt,
     AdaptivePlanHash:planHash,AdaptiveEpochId:epoch}).map(([key,value])=>({key,value}))}]};
  };
  const tick=preRegistryWatchdogTick(x.db,x.ecs,cluster,1000,signal);
  if(kind==='settled')assert.equal((await tick).adaptiveReady,false);
  else await assert.rejects(tick);
  assert.equal(x.writes.length,kind==='running'?0:1);
  for(const write of x.writes)assert.deepEqual(write.input.Key,{pk:'WATCHDOG',sk:'HEALTH'});
 }
});
test('pre-registry adaptive audit covers the full Chapter 4 volume and remains bounded',async()=>{
 const f=await setup(),x=emptyWatchdog();let pages=0, remaining=32_000;
 x.db.send=async(c:any)=>{
  if(c.constructor.name==='UpdateCommand'){x.writes.push(c);return{};}
  if(c.input?.ExpressionAttributeValues?.[':prefix']==='ADAPTIVE_CAMPAIGN#'){
   assert.equal(c.input.Limit,256);
   pages++;remaining-=c.input.Limit;
   return {Items:[],...(remaining>0?{LastEvaluatedKey:{pk:`page-${pages}`,sk:'cursor'}}:{})};
  }
  return {Items:[]};
 };
 const result=await preRegistryWatchdogTick(x.db,x.ecs,f.p.runtime.cluster,1000,signal);
 assert.equal(result.adaptiveReady,false);assert.equal(pages,125);assert.equal(x.writes.length,1);

 const bounded=emptyWatchdog();let boundedPages=0;
 bounded.db.send=async(c:any)=>{
  if(c.constructor.name==='UpdateCommand'){bounded.writes.push(c);return{};}
  if(c.input?.ExpressionAttributeValues?.[':prefix']==='ADAPTIVE_CAMPAIGN#'){
   boundedPages++;return {Items:[],LastEvaluatedKey:{pk:`page-${boundedPages}`,sk:'cursor'}};
  }
  return {Items:[]};
 };
 await assert.rejects(preRegistryWatchdogTick(bounded.db,bounded.ecs,f.p.runtime.cluster,1000,signal),
  error=>adaptiveRegisteredHostFailureMarker(error)==='ADAPTIVE_HOST_FAILED:WATCHDOG_PRE_ADAPTIVE_PAGINATION');
 assert.equal(boundedPages,256);assert.equal(bounded.writes.length,1);
});
test('pre-registry reconciles legacy inventory before adaptive audit while every adaptive/ECS fault still denies readiness',async()=>{
 const f=await setup();
 for(const kind of ['active','corrupt','pages','ecs']){const x=emptyWatchdog();
  const state={SchemaVersion:'14B.adaptive-session.2',Campaign:{Boundary:{Plan:{CampaignId:'unknown'}},Starts:[{TaskStopped:false}]}},
   row={pk:'ADAPTIVE_CAMPAIGN#unknown',sk:'SESSION',version:'14B.adaptive-store.1',canonical:encode(state),digest:hash(state)};
  if(kind==='active'||kind==='corrupt')x.db.send=async(c:any)=>{
   if(c.constructor.name==='UpdateCommand'){x.writes.push(c);return{};}
   if(c.input?.ExpressionAttributeValues?.[':prefix']==='ADAPTIVE_CAMPAIGN#')return {Items:[{...row,digest:kind==='active'?row.digest:hash('bad')}]};
   return {Items:[]};
  };
  if(kind==='pages')x.db.send=async(c:any)=>{
   if(c.constructor.name==='UpdateCommand'){x.writes.push(c);return{};}
   if(c.input?.ExpressionAttributeValues?.[':prefix']==='ADAPTIVE_CAMPAIGN#')return {Items:[],LastEvaluatedKey:{pk:'same',sk:'same'}};
   return {Items:[]};
  };
  if(kind==='ecs'){const task=f.p.runtime.cluster.replace(':cluster/',':task/')+'/'+'a'.repeat(32);x.ecs.send=async(c:any)=>c.constructor.name==='ListTasksCommand'?{taskArns:[task]}:
   {tasks:[{taskArn:task,taskDefinitionArn:f.p.runtime.taskDefinition,tags:[]}]};}
  await assert.rejects(preRegistryWatchdogTick(x.db,x.ecs,f.p.runtime.cluster,1000,signal));
  // Adaptive readiness remains denied. For audit-only adaptive failures the
  // independent legacy/scientific pass and its non-adaptive heartbeat already
  // completed; an unclassified ECS family still prevents that heartbeat.
  assert.equal(x.writes.length,kind==='ecs'?0:1);
 }
});
test('parent cancellation propagates once; changed live parent and lost CAS ACK do not silently retry',async()=>{
 const f=await setup(),s=JSON.parse(f.loaded.package.prepared.artifacts['initial-session.json']),p=structuredClone(f.f.f.snapshot);let writes=0,lose=false;
 const sessions:any={inspect:async()=>({canonical:encode(s),initialDigest:f.loaded.binding.initialSessionHash}),apply:async(_c:any,command:any)=>{
  assert.equal(command.Operation,'cancel');assert.equal(command.Reason,'parent-scientific-cancellation');assert.equal(command.ExpectedPlanHash,hash(s.Campaign.Boundary.Plan));
  s.Cancelled=true;writes++;if(lose)throw Error('lost committed ACK');}};
 const parent:any={inspect:async()=>p};await propagateRegisteredParentStop(f.loaded,parent,sessions,signal,()=>1001);assert.equal(writes,0);
 p.digest=hash('changed');await assert.rejects(propagateRegisteredParentStop(f.loaded,parent,sessions,signal,()=>1001));assert.equal(writes,0);
 p.state.cancelled=true;lose=true;await assert.rejects(propagateRegisteredParentStop(f.loaded,parent,sessions,signal,()=>1001));assert.equal(writes,1);
 await propagateRegisteredParentStop(f.loaded,parent,sessions,signal,()=>1001);assert.equal(writes,1);
});

test('deployment v2 has no numeric peer/self versions; existing concrete profile remains supported',async()=>{
 const f=await setup(),p=adaptiveRegistryDeployment(f.p);
 assert.deepEqual(parseAdaptiveRegistryDeployment(encode(p),hash(p)),p);
 assert.deepEqual(parseAdaptiveRegistryDeployment(encode(f.p),hash(f.p)),f.p);
 assert.equal(encode(p).includes('functionVersion'),false);assert.equal(Object.hasOwn(p,'watchdog'),false);
 for(const change of [{controller:{...p.controller,functionVersion:'1'}},{watchdog:{functionVersion:'1'}},{gateway:{...p.gateway,functionVersion:'1'}},
  {schemaVersion:'14B.adaptive-registry-deployment.3'},{parentCampaign:'other'},{gateway:{...p.gateway,urlDomain:'attacker.example'}}]){
  const changed={...p,...change};assert.throws(()=>parseAdaptiveRegistryDeployment(encode(changed),hash(changed)));
 }
});

test('deployment v2 controller validates the registered version before a domain effect',async()=>{
 const f=await setup(),p=adaptiveRegistryDeployment(f.p),handler=registeredAdaptiveDispatch('controller',p,f.registry,f.effect);
 await handler(f.event,f.context,signal);assert.equal(f.effects.calls,1);
 // Well-shaped trusted context of another published version still cannot work.
 await assert.rejects(handler(f.event,{...f.context,functionVersion:'8',invokedFunctionArn:f.context.invokedFunctionArn.replace(/:1$/,':8')},signal),
  (error:any)=>error instanceof AdaptiveRegisteredHostStageError&&error.code==='REGISTERED_BINDING');
 assert.equal(f.effects.calls,1);
 const before=f.effects.loads;
 for(const c of [{...f.context,functionVersion:'$LATEST'},{...f.context,invokedFunctionArn:f.context.invokedFunctionArn.replace('000000000000','111111111111')}])await assert.rejects(handler(f.event,c,signal));
 assert.equal(f.effects.loads,before);
});

for(const field of ['parent','runtime','inventory','environment','controller','gateway','watchdog'])test('deployment v2 retains registry drift guard: '+field,async()=>{
 const f=await setup(),p=adaptiveRegistryDeployment(f.p),r=f.loaded;
 if(field==='parent')r.binding={...r.binding,parentCampaign:'v2-other'};
 if(field==='runtime')r.controller.runtime={...r.controller.runtime,taskSeconds:2};
 if(field==='inventory')r.binding={...r.binding,runtimeInventoryHash:hash('drift')};
 if(field==='environment')r.binding={...r.binding,executionEnvironment:'aws'};
 if(field==='controller')r.controller.functionArn=r.controller.functionArn.replace(/:1$/,':2');
 if(field==='gateway')r.gateway.identity.roleId='AROA'+'B'.repeat(17);
 if(field==='watchdog')r.watchdog.campaigns=[];
 await assert.rejects(registeredAdaptiveDispatch('controller',p,f.registry,f.effect)(f.event,f.context,signal));assert.equal(f.effects.calls,0);
});

test('deployment v2 watchdog supports absence, not denied/corrupt registry or wrong registered version',async()=>{
 const f=await setup(),p=adaptiveRegistryDeployment(f.p),context={invokedFunctionArn:f.loaded.watchdog.functionArn,functionVersion:'1'},event={schemaVersion:'14B.adaptive-watchdog-request.1'};
 let fallback=0;const handler=registeredAdaptiveDispatch('watchdog',p,f.registry,async loaded=>{if(!loaded)fallback++;});
 f.registry.loadOptional=async()=>null;await handler(event,context,signal);assert.equal(fallback,1);
 f.registry.loadOptional=async()=>{throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};await assert.rejects(handler(event,context,signal));assert.equal(fallback,1);
 f.registry.loadOptional=async()=>f.loaded;
 await assert.rejects(handler(event,{functionVersion:'3',invokedFunctionArn:context.invokedFunctionArn.replace(/:1$/,':3')},signal),
  (error:any)=>error instanceof AdaptiveRegisteredHostStageError&&error.code==='REGISTERED_BINDING');assert.equal(fallback,1);
});

test('deployment v2 gateway still authenticates before lookup and enforces registered version after lookup',async()=>{
 const f=await setup(),g=f.loaded.gateway.identity,t='a'.repeat(32),context={invokedFunctionArn:g.functionAliasArn,functionVersion:'1'},
  event={version:'2.0',routeKey:'$default',rawPath:'/',rawQueryString:'',isBase64Encoded:false,requestContext:{domainName:g.urlDomain,accountId:'000000000000',timeEpoch:1001000,
   http:{method:'POST',path:'/'},authorizer:{iam:{accountId:'000000000000',userArn:'arn:aws:sts::000000000000:assumed-role/adaptive-rho-dev-adaptive-worker/'+t,userId:g.roleId+':'+t}}},
   body:encode({schemaVersion:'14B.adaptive-readiness-request.1',campaign:f.p.adaptiveCampaign,token:'11111111-1111-4111-8111-111111111111',dispatchHash:hash('dispatch'),operation:'ready'})};
 const handler=registeredAdaptiveDispatch('gateway',adaptiveRegistryDeployment(f.p),f.registry,f.effect,()=>1001000);
 await assert.rejects(handler({...event,requestContext:{...event.requestContext,authorizer:{}}},context,signal));assert.equal(f.effects.loads,0);
 await handler(event,context,signal);assert.equal(f.effects.calls,1);
 await assert.rejects(handler(event,{...context,functionVersion:'4'},signal),
  (error:any)=>error instanceof AdaptiveRegisteredHostStageError&&error.code==='REGISTERED_BINDING');assert.equal(f.effects.calls,1);
});
import {adoptQualifiedAdaptiveWorkerRevision} from '../lib/research-fast-path-adaptive-binding.js';
test('worker image repair adopts only the observed retained ECS revision and digest',async()=>{
 const {p}=await setup(),current=p.runtime;
 const receipt={schemaVersion:'research-fast-path.adaptive-worker-renewal.1',
  oldTaskDefinition:current.taskDefinition,oldImageDigest:current.imageDigest,
  taskDefinition:current.taskDefinition.replace(/:[0-9]+$/,':123'),imageDigest:hash('new worker'),
  manifestSha256:hash('manifest'),taskTemplateHash:hash('task template')};
 const adopted=adoptQualifiedAdaptiveWorkerRevision(p,receipt);
 assert.deepEqual(adopted.runtime,{...current,taskDefinition:receipt.taskDefinition,imageDigest:receipt.imageDigest});
 assert.equal(adopted.runtimeInventoryHash,p.runtimeInventoryHash);
 for(const change of [{oldImageDigest:receipt.imageDigest},{oldTaskDefinition:receipt.taskDefinition},
  {taskDefinition:current.taskDefinition},{taskDefinition:receipt.taskDefinition.replace('us-east-1','us-west-2')},
  {imageDigest:current.imageDigest},{manifestSha256:'latest'},{taskSeconds:300}]){
  assert.throws(()=>adoptQualifiedAdaptiveWorkerRevision(p,{...receipt,...change}));
 }
});
