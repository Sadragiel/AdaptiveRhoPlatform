import assert from 'node:assert/strict';
import test from 'node:test';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {AdaptiveScientificCompletionStore,sendAdaptiveScientificCallback,publishAdaptiveScientificPair,parseAdaptiveCompletionBinding} from '../lib/adaptive-scientific-completion.js';
import {completionFixture} from './fixtures/adaptive-completion.js';
import {signal,clock} from './fixtures/adaptive-scientific.js';
import {h} from './fixtures/adaptive-result.js';
import {boundAdaptiveCompletion,type AdaptiveCompletionProfile} from '../lib/adaptive-completion-host.js';
import {tokenFreeAdaptiveWork} from '../lib/adaptive-runtime-registry.js';

/** Minimal transaction simulator for unit coverage; separate real DB suite is mandatory. */
async function setup(){
 const f=await completionFixture(),key=(o:any)=>JSON.stringify([o.pk,o.sk]),rows=new Map(f.rows.map(r=>[key(r),structuredClone(r)]));
 const effects={writes:0,sends:0,lose:false,deny:false,before:()=>{},now:1001,retries:1};
 const client={config:{maxAttempts:async()=>effects.retries},send:async(c:any)=>{
  if(effects.deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  const input=c.input;if(c.constructor.name==='GetCommand')return {Item:structuredClone(rows.get(key(input.Key)))};
  assert.equal(c.constructor.name,'TransactWriteCommand');effects.before();
  for(const item of input.TransactItems){const op=item.ConditionCheck??item.Put,r=rows.get(key(op.Key??op.Item));
   if(op.ConditionExpression==='attribute_not_exists(pk)'){if(r)throw Error('conditional');continue;}
   for(const [alias,name]of Object.entries<string>(op.ExpressionAttributeNames)){
    const value=op.ExpressionAttributeValues[alias.replace('#',':')];if(!r||r[name]!==value)throw Error('conditional');
   }
  }
  for(const item of input.TransactItems)if(item.Put)rows.set(key(item.Put.Item),structuredClone(item.Put.Item));
  effects.writes++;if(effects.lose){effects.lose=false;throw Error('lost committed ACK');}return {};
 }} as unknown as DynamoDBDocumentClient;
 const store=()=>new AdaptiveScientificCompletionStore(client,'synthetic',f.bindingRaw,f.ports,()=>effects.now);
 const get=(pk:string,sk:string)=>rows.get(JSON.stringify([pk,sk]));
 return {...f,rows,effects,store,get,client};
}

async function hostSetup(){const f=await setup(),functionArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1',
 executionArn='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-adaptive-controller:unit',registryHash=h('8');
 f.rows.set(JSON.stringify([f.pk,'RUNTIME_BINDING']),{pk:f.pk,sk:'RUNTIME_BINDING',version:'14B.adaptive-runtime-binding.1',digest:registryHash});
 const profile:AdaptiveCompletionProfile={schemaVersion:'14B.adaptive-completion-profile.1',account:'000000000000',parents:[f.binding.parentCampaign],
  producerImageDigest:f.binding.producerImageDigest,runtimeHash:f.binding.runtimeHash,runtimeInventoryHash:f.binding.runtimeInventoryHash,
  validatorSourceHash:f.binding.validatorSourceHash,executionEnvironment:'local-simulation'};
 let sends=0,loads=0,failSend=false;
 const loaded:any={binding:f.binding,registryHash,package:{bindingRaw:f.bindingRaw,completionFunctionArn:functionArn,work:tokenFreeAdaptiveWork(f.body),options:f.x.options},controller:{runtime:f.x.scope.runtime,executionArn}};
 const objects={read:f.publication.read,putIfAbsent:async(key:string,bytes:Uint8Array)=>{const prior=f.objects.get(JSON.stringify([key,'v1']));
  if(prior){assert.ok(prior.equals(Buffer.from(bytes)));return'v1';}return f.publication.putIfAbsent(key,bytes);}};
 const handler=boundAdaptiveCompletion(profile,{load:async()=>{loads++;return loaded;}},async()=>({store:f.store(),objects,finalization:f.x.ports,
  sendSuccess:async(token,output)=>{assert.equal(token,f.token);assert.equal(JSON.parse(output).schemaVersion,'14B.adaptive-completion.1');sends++;if(failSend)throw Error('synthetic SECRET');}}),()=>f.effects.now);
 const context={invokedFunctionArn:functionArn,functionVersion:'1',awsRequestId:'11111111-1111-4111-8111-111111111111'},event={operation:'complete',executionArn,work:JSON.parse(f.body)};
 return{...f,handler,profile,loaded,context,event,sendCount:()=>sends,loadCount:()=>loads,failSend:()=>{failSend=true;}};
}
test('bound host owns one semantic finalization/publication/acceptance/callback and read-only verify',async()=>{
 const f=await hostSetup(),result=await f.handler(f.event,f.context,signal);assert.equal(result.schemaVersion,'14B.adaptive-host-completed.1');assert.equal(f.sendCount(),1);
 assert.equal(f.effects.writes,3);await assert.rejects(f.handler(f.event,f.context,signal));assert.equal(f.sendCount(),1);
 const output={schemaVersion:'14B.adaptive-completion.1',experimentId:f.binding.parentCampaign,configurationHash:f.binding.configurationHash,...f.pair,completionHash:result.completionHash};
 const verified=await f.handler({operation:'verify-adaptive-pair',executionArn:f.binding.workflowExecutionArn,output},f.context,signal);assert.ok('verified' in verified&&verified.verified);assert.equal(f.effects.writes,3);
});
test('four simultaneous completion hosts produce one submission',async()=>{const f=await hostSetup();const results=await Promise.allSettled(Array.from({length:4},()=>f.handler(f.event,f.context,signal)));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.sendCount(),1);});
test('lost host intent ACK permanently refuses publication/callback replay',async()=>{const f=await hostSetup();f.effects.lose=true;
 await assert.rejects(f.handler(f.event,f.context,signal));await assert.rejects(f.handler(f.event,f.context,signal));assert.equal(f.effects.writes,1);assert.equal(f.sendCount(),0);});
test('lost send ACK does not authorize a second host attempt and secret text is redacted',async()=>{const f=await hostSetup();f.failSend();
 await assert.rejects(f.handler(f.event,f.context,signal),e=>!(e as Error).message.includes('SECRET'));await assert.rejects(f.handler(f.event,f.context,signal));assert.equal(f.sendCount(),1);});
test('host validates deployment/input/function/workflow before claiming any effect',async()=>{const f=await hostSetup();
 for(const event of [{...f.event,extra:true},{...f.event,operation:'launch'},{...f.event,executionArn:f.binding.workflowExecutionArn},
  {...f.event,work:{...f.event.work,task_token:'different'}},{...f.event,work:{...f.event.work,experiment_id:'v2-foreign'}}])await assert.rejects(f.handler(event,f.context,signal));
 await assert.rejects(f.handler(f.event,{...f.context,functionVersion:'2'},signal));assert.equal(f.effects.writes,0);assert.equal(f.sendCount(),0);
 f.loaded.binding={...f.binding,producerImageDigest:h('9')};await assert.rejects(f.handler(f.event,f.context,signal));assert.equal(f.effects.writes,0);
});
test('pair publication/read-back and atomic completion preserve ancestry, counters and secret boundary',async()=>{
 const f=await setup(),money=JSON.stringify(f.get('MONTH#synthetic','EXECUTION_RESERVATIONS'));
 const result=await f.store().accept(f.body,f.receipt,f.pair,signal);assert.equal(result.replayed,false);assert.equal(f.effects.writes,1);
 assert.equal(f.writes.length,4);assert.equal((await f.store().inspect(signal))!.digest,result.completionHash);
 assert.equal((await f.store().accept(f.body,f.receipt,f.pair,signal)).replayed,true);assert.equal(f.effects.writes,1);
 assert.equal(JSON.stringify(f.get('MONTH#synthetic','EXECUTION_RESERVATIONS')),money);assert.equal(f.get('EXECUTION_GLOBAL','CAPACITY').active,0);
 assert.ok(!JSON.stringify([...f.rows.values()]).includes(f.token));assert.ok(![...f.objects.values()].some(b=>b.includes(f.token)));
 let sends=0;const port={sendSuccess:async(token:string,output:string)=>{assert.equal(token,f.token);assert.equal(JSON.parse(output).reduction.stage,'reduction');sends++;}};
 await sendAdaptiveScientificCallback(f.store(),f.body,port,signal);
 await assert.rejects(sendAdaptiveScientificCallback(f.store(),f.body,port,signal));assert.equal(sends,1);
});

test('read-only adaptive workflow gate verifies both accepted refs, not caller claims',async()=>{
 const f=await setup();await f.store().accept(f.body,f.receipt,f.pair,signal);
 const claim=await f.store().claimCallback(f.body,signal),output=JSON.parse(claim.output),before=f.effects.writes;
 const gate=await f.store().verifyWorkflowResult(f.body,output,f.binding.workflowExecutionArn,signal);
 assert.equal(gate.verified,true);assert.equal(gate.completionHash,output.completionHash);assert.equal(f.effects.writes,before);
 for(const changed of [{...output,completionHash:h('9')},{...output,extra:true},{...output,reduction:output.execution},{...output,experimentId:'v2-other'}])
  await assert.rejects(f.store().verifyWorkflowResult(f.body,changed,f.binding.workflowExecutionArn,signal));
 await assert.rejects(f.store().verifyWorkflowResult(f.body,output,f.binding.workflowExecutionArn+'other',signal));
 f.get(f.ak,'GRANT').cancelled=true;await assert.rejects(f.store().verifyWorkflowResult(f.body,output,f.binding.workflowExecutionArn,signal));
 assert.equal(f.effects.writes,before);
});
test('single transaction race winner; cold-store replay and lost acceptance ACK reconcile without writes',async()=>{
 const f=await setup();f.effects.lose=true;
 const results=await Promise.all(Array.from({length:4},()=>f.store().accept(f.body,f.receipt,f.pair,signal)));
 assert.equal(f.effects.writes,1);assert.ok(results.every(r=>r.completionHash===results[0].completionHash));
 assert.ok(await f.store().inspect(signal));assert.equal(f.effects.sends,0);
});
test('lost callback-intent ACK never sends or infers resend permission on restart',async()=>{
 const f=await setup();await f.store().accept(f.body,f.receipt,f.pair,signal);f.effects.lose=true;
 let sends=0;const port={sendSuccess:async()=>{sends++;}};
 await assert.rejects(sendAdaptiveScientificCallback(f.store(),f.body,port,signal));
 assert.ok(f.get(f.pk,'CALLBACK_INTENT#execution'));
 await assert.rejects(sendAdaptiveScientificCallback(f.store(),f.body,port,signal));assert.equal(sends,0);
});
test('send failure is unconfirmed, raw transport message redacted; no retry; AccessDenied preserved',async()=>{
 for(const denied of [false,true]){
  const f=await setup();await f.store().accept(f.body,f.receipt,f.pair,signal);let sends=0;
  const error=Object.assign(Error(f.token),{name:denied?'AccessDeniedException':'NetworkError'});
  const port={sendSuccess:async()=>{sends++;throw error;}};
  await assert.rejects(sendAdaptiveScientificCallback(f.store(),f.body,port,signal),e=>denied?e===error:!(e as Error).message.includes(f.token));
  await assert.rejects(sendAdaptiveScientificCallback(f.store(),f.body,port,signal));assert.equal(sends,1);
 }
});
const mutations:Record<string,(f:Awaited<ReturnType<typeof setup>>)=>void>={
 disabled:f=>{f.get(f.pk,'ADAPTIVE_BINDING').enabled=false;},unfunded:f=>{f.get(f.ak,'GRANT').funded=false;},cancelled:f=>{f.get(f.ak,'GRANT').cancelled=true;},
 grantBinding:f=>{f.get(f.ak,'GRANT').parent_binding_hash=h('9');},workflow:f=>{f.get(f.pk,'WORKFLOW').canonical='{}';},
 ancestor:f=>{f.get(f.pk,'STAGE_RESULT#training').artifact_canonical='{}';},admission:f=>{f.get(`ADMISSION#${f.binding.parentCampaign}`,'STATE').registration_hash=h('9');},
 parent:f=>{f.x.snapshot.revision++;},session:f=>{f.x.state.Revision++;},active:f=>{f.summary.active=1;},
 legacy:f=>{f.x.snapshot.state.attempts.push({stage:'execution',stopped:true});},parentCancel:f=>{f.x.snapshot.state.cancelled=true;},
 expired:f=>{f.effects.now=3000;},regressed:f=>{f.effects.now=999;},sdkRetries:f=>{f.effects.retries=2;},
 bytes:f=>{f.objects.set([...f.objects.keys()][0],Buffer.from('corrupt'));},
 mixedStage:f=>{f.rows.set(JSON.stringify([f.pk,'STAGE_RESULT#reduction']),{pk:f.pk,sk:'STAGE_RESULT#reduction',legacy:true});},
 parentRace:f=>{f.effects.before=()=>{f.get(f.pk,'STATE').revision++;};},
 sessionRace:f=>{f.effects.before=()=>{f.get(f.ak,'SESSION').digest=h('9');};},
 cancelRace:f=>{f.effects.before=()=>{f.get(f.ak,'GRANT').cancelled=true;};},
 dependencyRace:f=>{f.effects.before=()=>{f.get(f.pk,'STAGE_RESULT#selection').digest=h('9');};},
};
for(const[label,mutate]of Object.entries(mutations))test('acceptance fails closed without partial writes: '+label,async()=>{
 const f=await setup();mutate(f);await assert.rejects(f.store().accept(f.body,f.receipt,f.pair,signal));
 assert.equal(f.effects.writes,0);assert.equal(f.get(f.pk,'ADAPTIVE_COMPLETION'),undefined);assert.equal(f.get(f.pk,'STAGE_RESULT#execution'),undefined);
});
test('forged receipt/hash-only callback/changed token/pair/extra binding denied',async()=>{
 const f=await setup();await assert.rejects(f.store().accept(f.body,{...f.receipt},f.pair,signal),/trusted/);
 assert.throws(()=>parseAdaptiveCompletionBinding(JSON.stringify({...f.binding,unknown:true})));
 await assert.rejects(f.store().accept(f.body,f.receipt,{...f.pair,reduction:{...f.pair.reduction,sha256:h('9')}},signal));
 await f.store().accept(f.body,f.receipt,f.pair,signal);
 await assert.rejects(f.store().claimCallback(f.x.body,signal));
 await assert.rejects(f.store().claimCallback(JSON.stringify({...JSON.parse(f.body),task_token:'different'}),signal));
});
test('publication failure/abortion never accepts a pair or calls callbacks',async()=>{
 const f=await setup();let writes=0;
 const ports={guard:async()=>{},putIfAbsent:async()=>{writes++;throw Error('uncertain publication');},read:f.publication.read};
 await assert.rejects(publishAdaptiveScientificPair(f.body,f.receipt,f.bindingRaw,ports,signal));assert.equal(writes,1);
 const ac=new AbortController();ac.abort();await assert.rejects(f.store().accept(f.body,f.receipt,f.pair,ac.signal));assert.equal(f.effects.writes,0);
});
test('read-after-write AccessDenied is not swallowed as reconciled success',async()=>{
 const f=await setup();f.effects.deny=true;
 await assert.rejects(f.store().accept(f.body,f.receipt,f.pair,signal),e=>(e as Error).name==='AccessDeniedException');assert.equal(f.effects.writes,0);
});
test('AccessDenied during reconciliation takes precedence over preceding lost transaction ACK',async()=>{
 const f=await setup();let denyReads=false;
 const wrapped={config:f.client.config,send:async(c:any,o:any)=>{
  if(denyReads)throw Object.assign(Error('read permission denied'),{name:'AccessDeniedException'});
  const result=await f.client.send(c,o);
  if(c.constructor.name==='TransactWriteCommand'){denyReads=true;throw Error('lost ACK');}return result;
 }} as unknown as DynamoDBDocumentClient;
 const store=new AdaptiveScientificCompletionStore(wrapped,'synthetic',f.bindingRaw,f.ports,clock);
 await assert.rejects(store.accept(f.body,f.receipt,f.pair,signal),e=>(e as Error).name==='AccessDeniedException');
 assert.equal(f.effects.writes,1);assert.equal(f.get(f.pk,'CALLBACK_INTENT#execution'),undefined);
});
test('cancellation between callback claim and fresh pre-send guard prevents send',async()=>{
 const f=await setup();await f.store().accept(f.body,f.receipt,f.pair,signal);let sends=0;
 const store=f.store(),wrapped={claimCallback:async(body:string,s:AbortSignal)=>{const c=await store.claimCallback(body,s);f.get(f.ak,'GRANT').cancelled=true;return c;},checkBeforeSend:store.checkBeforeSend.bind(store)};
 await assert.rejects(sendAdaptiveScientificCallback(wrapped,f.body,{sendSuccess:async()=>{sends++;}},signal));assert.equal(sends,0);
});
