/** Synthetic transaction interpreter for fast faults. Actual DynamoDB runner
 * separately checks these conditions, so this is not our only transaction proof. */
import assert from 'node:assert/strict';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {AdaptiveScientificAdmissionStore} from '../../lib/adaptive-scientific-admission.js';
import {AdaptiveRuntimeRegistry,tokenFreeAdaptiveWork} from '../../lib/adaptive-runtime-registry.js';
import {adaptiveControllerCompletionWorkflow} from '../../lib/adaptive-controller-completion-workflow.js';
import {AdaptiveControllerStartStore,startAdaptiveControllerOnce,type AdaptiveStartReview} from '../../lib/adaptive-controller-start.js';
import {AdaptiveSessionStore} from '../../lib/adaptive-session-store.js';
import {admissionFixture,encode,digest,hash,signal} from './adaptive-admission.js';
export async function startFixture(){
 const token='synthetic-local-start-capability',f=await admissionFixture(token),rows=new Map(f.rows.map(r=>[encode([r.pk,r.sk]),structuredClone(r)])),
  key=(r:any)=>encode([r.pk,r.sk]),objects=new Map<string,Buffer>(),effects={writes:0,reads:0,lose:false,deny:false,now:f.now,before:()=>{},sends:0,describe:0,failSend:false};
 const client={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{
  if(effects.deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  if(c.constructor.name==='GetCommand'){effects.reads++;return{Item:structuredClone(rows.get(key(c.input.Key)))};}
  assert.equal(c.constructor.name,'TransactWriteCommand');effects.before();
  for(const item of c.input.TransactItems){const op=item.ConditionCheck??item.Put??item.Update,r=rows.get(key(op.Key??op.Item)),values=op.ExpressionAttributeValues;
   if(op.ConditionExpression==='attribute_not_exists(pk)'){if(r)throw Error('conditional');continue;}
   if(item.Update&&values[':delta']!==undefined){if(r?.reserved_micro_usd!==values[':prior'])throw Error('monthly conditional');continue;}
   if(op.Key?.pk==='WATCHDOG'){
    if(!r||r.last_success<values[':fresh']||r.last_success>values[':now']||r.adaptive_last_success<values[':fresh']||r.adaptive_last_success>values[':now']||
     r.adaptive_version!==values[':version']||r.adaptive_scope_hash!==values[':scope'])throw Error('watchdog conditional');continue;
   }
   for(const [alias,name]of Object.entries<string>(op.ExpressionAttributeNames))if(!r||r[name]!==values[alias.replace(/^#[nk]/,':v')])throw Error('conditional');
  }
  for(const item of c.input.TransactItems){if(item.Put)rows.set(key(item.Put.Item),structuredClone(item.Put.Item));
   if(item.Update){const r=rows.get(key(item.Update.Key))!,v=item.Update.ExpressionAttributeValues;
    if(v[':delta']!==undefined)r.reserved_micro_usd+=v[':delta'];else{r.adaptive_launch_enabled=v[':enabled'];r.controller_start_hash=v[':start'];}}}
  effects.writes++;if(effects.lose){effects.lose=false;throw Error('lost committed ACK');}return{};
 }} as unknown as DynamoDBDocumentClient;
 await new AdaptiveScientificAdmissionStore(client,'synthetic',f.input,encode(f.review),hash(f.review),f.f.ports,f.f.processor,()=>effects.now).admit(signal);
 const objectPort={putIfAbsent:async(key:string,bytes:Uint8Array)=>{if(objects.has(key))assert.deepEqual(objects.get(key),Buffer.from(bytes));else objects.set(key,Buffer.from(bytes));return 'local-v1';},
  read:async(key:string,version:string)=>{assert.equal(version,'local-v1');const b=objects.get(key);if(!b)throw Error('object absent');return Buffer.from(b);}};
 const registry=new AdaptiveRuntimeRegistry(client,'synthetic',objectPort),raw=encode({schemaVersion:'14B.adaptive-runtime-package.1',prepared:f.prepared,bindingRaw:f.input.bindingRaw,
  work:tokenFreeAdaptiveWork(f.input.body),options:f.input.options,completionFunctionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1'}),
  loaded=await registry.publishAndRegister(raw,signal,effects.now),definition=encode(adaptiveControllerCompletionWorkflow(loaded.controller,loaded.manifest.controllerHash,f.input.specification.scheduler,
   {functionArn:loaded.package.completionFunctionArn,parentCampaign:f.binding.parentCampaign,timeoutSeconds:120}).definition),
  review:AdaptiveStartReview={schemaVersion:'14B.adaptive-start-review.1',registryHash:loaded.registryHash,workflowArn:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-adaptive-controller:1',
   workflowDefinitionHash:digest(definition),invokerArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-launch:1',completionTimeoutSeconds:120,
   financialEvidenceHash:hash('SYNTHETIC_REVIEW'),serviceBoundsHash:hash('SYNTHETIC_NOT_A_PRICE_OR_VOLUME_PROOF'),observedAt:f.now,expiresAt:2100};
 rows.set(encode(['WATCHDOG','HEALTH']),{pk:'WATCHDOG',sk:'HEALTH',last_success:f.now,adaptive_last_success:f.now,adaptive_version:'14B.adaptive-watchdog.1',adaptive_scope_hash:loaded.manifest.watchdogHash});
 effects.writes=0;effects.reads=0;
 const metadata=JSON.parse(f.input.body);delete metadata.callback_token_hash;metadata.task_token=token;const body=encode(metadata),
  context={invokedFunctionArn:review.invokerArn,awsRequestId:'11111111-1111-4111-8111-111111111111'},
  sessions=new AdaptiveSessionStore(client,'synthetic',f.f.processor,f.binding.grantHash,()=>effects.now),
  store=()=>new AdaptiveControllerStartStore(client,'synthetic',f.binding.parentCampaign,encode(review),hash(review),registry,{parent:f.f.ports.campaign,sessions},()=>effects.now),
  transport={describe:async(arn:string)=>{effects.describe++;return{arn,definition,type:'STANDARD',status:'ACTIVE'};},
   start:async(request:any)=>{effects.sends++;assert.equal(request.stateMachineArn,review.workflowArn);assert.equal(request.name,loaded.controller.executionArn.split(':').at(-1));
    assert.equal(JSON.parse(request.input).work.task_token,token);if(effects.failSend)throw Error(token);return{executionArn:loaded.controller.executionArn};}},
  run=()=>startAdaptiveControllerOnce(store(),body,context,transport,signal),get=(pk:string,sk:string)=>rows.get(encode([pk,sk]));
 return{f,token,body,raw,rows,objectPort,registry,loaded,review,definition,context,client,effects,store,transport,run,get,sessions};
}
