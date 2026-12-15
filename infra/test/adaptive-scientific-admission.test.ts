import test from 'node:test';
import assert from 'node:assert/strict';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {AdaptiveScientificAdmissionStore} from '../lib/adaptive-scientific-admission.js';
import {admissionFixture,signal,encode,digest} from './fixtures/adaptive-admission.js';

async function setup(){const f=await admissionFixture(),key=(o:any)=>encode([o.pk,o.sk]),rows=new Map(f.rows.map(r=>[key(r),structuredClone(r)]));
 const effects={writes:0,lose:false,deny:false,now:f.now,retries:1,before:()=>{}};
 const client={config:{maxAttempts:async()=>effects.retries},send:async(c:any)=>{
  if(effects.deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  if(c.constructor.name==='GetCommand')return{Item:structuredClone(rows.get(key(c.input.Key)))};
  assert.equal(c.constructor.name,'TransactWriteCommand');effects.before();
  for(const item of c.input.TransactItems){const op=item.ConditionCheck??item.Put??item.Update,r=rows.get(key(op.Key??op.Item));
   if(op.ConditionExpression==='attribute_not_exists(pk)'){if(r)throw Error('conditional');continue;}
   if(item.Update){if(r?.reserved_micro_usd!==op.ExpressionAttributeValues[':prior'])throw Error('conditional');continue;}
   for(const [alias,name]of Object.entries<string>(op.ExpressionAttributeNames))if(!r||r[name]!==op.ExpressionAttributeValues[alias.replace('#n',':v')])throw Error('conditional');
  }
  for(const item of c.input.TransactItems){if(item.Put)rows.set(key(item.Put.Item),structuredClone(item.Put.Item));if(item.Update)rows.get(key(item.Update.Key)).reserved_micro_usd+=item.Update.ExpressionAttributeValues[':delta'];}
  effects.writes++;if(effects.lose){effects.lose=false;throw Error('lost committed ACK');}return{};
 }} as unknown as DynamoDBDocumentClient;
 const store=()=>new AdaptiveScientificAdmissionStore(client,'synthetic',f.input,encode(f.review),digest(encode(f.review)),f.f.ports,f.f.processor,()=>effects.now);
 const get=(pk:string,sk:string)=>rows.get(encode([pk,sk]));return{...f,rows,effects,client,store,get};
}
test('one atomic additional debit, five bound records, real C# state, disarmed grant and no parent/global edits',async()=>{
 const f=await setup(),before=encode(f.get(f.pk,'STATE')),r=await f.store().admit(signal);
 assert.equal(r.replayed,false);assert.equal(f.effects.writes,1);assert.equal(r.launchAuthorized,false);
 assert.equal(f.get('MONTH#1970-01','EXECUTION_RESERVATIONS').reserved_micro_usd,f.review.parentReservedMicroUsd+100000);
 assert.equal(f.get(f.ak,'GRANT').adaptive_launch_enabled,false);assert.equal(f.get(f.ak,'SESSION').digest,f.binding.initialSessionHash);
 assert.equal(f.get('EXECUTION_GLOBAL','CAPACITY').active,0);assert.equal(encode(f.get(f.pk,'STATE')),before);
 assert.equal((await f.store().admit(signal)).replayed,true);assert.equal(f.effects.writes,1);
});
test('cumulative historical reservations stay bounded by the ledger without being added to actual AWS spend twice',async()=>{
 const f=await setup(),month=f.get('MONTH#1970-01','EXECUTION_RESERVATIONS');
 month.cap_micro_usd=21_000_000;month.reserved_micro_usd=20_520_240;
 f.review.observedAccountCostMicroUsd=1_572_000;
 const result=await f.store().admit(signal);
 assert.equal(result.replayed,false);assert.equal(f.effects.writes,1);
 assert.equal(month.reserved_micro_usd,20_620_240);
});
test('four concurrent writers and lost commit ACK debit exactly once; cold replay is read-only',async()=>{
 const f=await setup();f.effects.lose=true;const results=await Promise.all(Array.from({length:4},()=>f.store().admit(signal)));
 assert.equal(f.effects.writes,1);assert.ok(results.every(r=>r.admissionHash===results[0].admissionHash));
 assert.equal(f.get('MONTH#1970-01','EXECUTION_RESERVATIONS').reserved_micro_usd,f.review.parentReservedMicroUsd+100000);
 assert.ok(await f.store().inspect(signal));assert.equal(f.effects.writes,1);
});
const mutations:Record<string,(f:Awaited<ReturnType<typeof setup>>)=>void>={
 expired:f=>{f.effects.now=2000;},futureEvidence:f=>{f.review.observedAt=1002;},staleEvidence:f=>{f.review.expiresAt=1999;},
 monthlyCap:f=>{f.get('MONTH#1970-01','EXECUTION_RESERVATIONS').reserved_micro_usd=3950000;},
 accountCap:f=>{f.review.observedAccountCostMicroUsd=19990000;},missingMonth:f=>{f.rows.delete(encode(['MONTH#1970-01','EXECUTION_RESERVATIONS']));},
 partialMonth:f=>{f.get('MONTH#1970-01','EXECUTION_RESERVATIONS').reserved_micro_usd=1;},retries:f=>{f.effects.retries=2;},
 cancelled:f=>{f.f.snapshot.state.cancelled=true;},parentDigest:f=>{f.f.snapshot.digest='sha256:'+'9'.repeat(64);},
 legacy:f=>{f.f.snapshot.state.attempts.push({stage:'execution',stopped:true});},active:f=>{f.f.snapshot.state.attempts.push({stage:'selection',stopped:false});},
 badState:f=>{f.input.prepared={...f.input.prepared,artifacts:{...f.input.prepared.artifacts,'initial-session.json':'{}'}};},badSource:f=>{f.input.prepared={...f.input.prepared,artifacts:{...f.input.prepared.artifacts,'source.json':'{}'}};},
 badGrant:f=>{f.input.bindingRaw=encode({...f.binding,grantHash:'sha256:'+'9'.repeat(64)});f.review.bindingHash=digest(f.input.bindingRaw);},
 reviewCap:f=>{f.review.maximumAdditionalMicroUsd=99999;},workflow:f=>{f.get(f.pk,'WORKFLOW').canonical='{}';},
 ancestor:f=>{f.get(f.pk,'STAGE_RESULT#selection').artifact_canonical='{}';},
 bindingRace:f=>{f.effects.before=()=>{f.rows.set(encode([f.pk,'ADAPTIVE_BINDING']),{pk:f.pk,sk:'ADAPTIVE_BINDING',enabled:false});};},
 parentRace:f=>{f.effects.before=()=>{f.get(f.pk,'STATE').revision++;};},
 monthRace:f=>{f.effects.before=()=>{f.get('MONTH#1970-01','EXECUTION_RESERVATIONS').reserved_micro_usd++;};},
 ancestorRace:f=>{f.effects.before=()=>{f.get(f.pk,'STAGE_RESULT#training').digest='bad';};},
 callbackRace:f=>{f.effects.before=()=>{f.rows.set(encode([f.pk,'CALLBACK_INTENT#execution']),{pk:f.pk,sk:'CALLBACK_INTENT#execution'});};},
 reuseChild:f=>{f.rows.set(encode([`ADMISSION#${f.binding.adaptiveCampaign}`,'STATE']),{pk:`ADMISSION#${f.binding.adaptiveCampaign}`,sk:'STATE',kind:'LEGACY'});},
};
for(const[name,mutate]of Object.entries(mutations))test('admission refuses '+name+' without partial grant/session/debit',async()=>{
 const f=await setup();mutate(f);await assert.rejects(async()=>f.store().admit(signal));assert.equal(f.effects.writes,0);
 assert.equal(f.get(f.ak,'GRANT'),undefined);assert.equal(f.get(f.ak,'SESSION'),undefined);
});
test('AccessDenied propagates without retry or reconciliation',async()=>{const f=await setup();f.effects.deny=true;
 await assert.rejects(f.store().admit(signal),e=>(e as Error).name==='AccessDeniedException');assert.equal(f.effects.writes,0);});
test('unknown transaction failure without a receipt never retries',async()=>{const f=await setup();f.effects.before=()=>{throw Error('unknown');};
 await assert.rejects(f.store().admit(signal),/unknown/);assert.equal(f.effects.writes,0);assert.equal(await f.store().inspect(signal),null);});
test('expired completed admission remains inspectable, but cannot be re-admitted or activated',async()=>{const f=await setup();await f.store().admit(signal);f.effects.now=3000;
 assert.equal((await f.store().inspect(signal))!.launchAuthorized,false);await assert.rejects(f.store().admit(signal));assert.equal(f.effects.writes,1);});
test('partial/changed funded state is not a successful read recovery',async()=>{const f=await setup();await f.store().admit(signal);f.get(f.ak,'GRANT').cancelled=true;
 await assert.rejects(f.store().inspect(signal));await assert.rejects(f.store().admit(signal));assert.equal(f.effects.writes,1);});
test('AccessDenied during lost-ACK readback propagates; no second debit',async()=>{
 const f=await setup();let committed=false;const denied=Object.assign(Error('readback denied'),{name:'AccessDeniedException'});
 const client={config:f.client.config,send:async(c:any)=>{if(committed)throw denied;const result=await f.client.send(c);
  if(c.constructor.name==='TransactWriteCommand'){committed=true;throw Error('lost commit ACK');}return result;}} as unknown as DynamoDBDocumentClient;
 const store=new AdaptiveScientificAdmissionStore(client,'synthetic',f.input,encode(f.review),digest(encode(f.review)),f.f.ports,f.f.processor,()=>f.now);
 await assert.rejects(store.admit(signal),e=>e===denied);assert.equal(f.effects.writes,1);assert.ok(await f.store().inspect(signal));assert.equal(f.effects.writes,1);
});
test('review pin, unknown fields and caller mutation cannot substitute approved scope',async()=>{
 const f=await setup();assert.throws(()=>new AdaptiveScientificAdmissionStore(f.client,'synthetic',f.input,encode(f.review),'sha256:'+'9'.repeat(64),f.f.ports,f.f.processor));
 const raw=encode({...f.review,launchAuthorized:true});assert.throws(()=>new AdaptiveScientificAdmissionStore(f.client,'synthetic',f.input,raw,digest(raw),f.f.ports,f.f.processor));
 const store=f.store();f.input.budget.otherServices.kms=0;f.review.maximumAdditionalMicroUsd=1;
 assert.equal((await store.admit(signal)).additionalReservedMicroUsd,100000);
});
