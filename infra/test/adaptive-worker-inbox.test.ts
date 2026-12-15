import assert from 'node:assert/strict';
import test from 'node:test';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {DynamoAdaptiveWorkerInbox} from '../lib/adaptive-worker-inbox.js';
import {fixture,hash} from './fixtures/adaptive-result.js';
const signal=new AbortController().signal;
async function setup(){
 const f=await fixture(),p={CampaignId:f.d.campaign,LogicalPartitions:2,DeadlineUnixSeconds:2000,
  Parameters:{EpochId:'initial',ExecutionProfileHash:f.d.executionProfileHash,ConfigurationHash:f.d.configurationHash,ExperimentId:f.d.experimentId}};
 f.d.planHash=hash(p);f.report.Progress.PlanHash=f.d.planHash;f.report.Progress.Telemetry.Final=false;
 const s:any={SchemaVersion:'14B.adaptive-session.2',Cancelled:false,LastObservedUnixSeconds:1000,Campaign:{Boundary:{Plan:p,Pending:null,Stopped:false},Closures:[],
  Starts:[{Token:f.d.token,Fence:1,TaskStopped:false,Outcome:0,PlanHash:f.d.planHash,Partition:0}]},Tasks:[{Token:f.d.token,Fence:1,TaskId:f.expectation.taskId}]};
 const canonical=JSON.stringify(s),binding={dispatch:JSON.stringify(f.d),snapshot:{canonical,digest:hash(s),initialDigest:hash('initial'),summary:{id:f.d.campaign,deadline:2000,budget:1000,perStart:100,maxStarts:4,maxWorkers:2}} as any,
  taskId:f.expectation.taskId,maximumSamples:4,progressIntervalMilliseconds:100};
 const rows=new Map<string,any>();let writes=0,lost=false;
 const db={config:{maxAttempts:async()=>1},send:async(cmd:any)=>{
  const c=cmd.input;if(c.Key){assert.equal(c.ConsistentRead,true);return {Item:rows.get(c.Key.pk+'|'+c.Key.sk)};}
  writes++;assert.equal(c.TransactItems.filter((t:any)=>t.ConditionCheck).length,3);
  const conditions=c.TransactItems.filter((t:any)=>t.ConditionCheck).map((t:any)=>t.ConditionCheck);
  assert.ok(conditions[1].ConditionExpression.includes('maximum_progress_samples = :samples'));
  assert.equal(conditions[1].ExpressionAttributeValues[':samples'],4);
  for(const t of c.TransactItems){if(t.Put&&rows.has(t.Put.Item.pk+'|'+t.Put.Item.sk))throw Error('conditional insert');}
  for(const t of c.TransactItems){
   if(t.Put){assert.ok(t.Put.Item.pk.startsWith('ADAPTIVE_INBOX#'));rows.set(t.Put.Item.pk+'|'+t.Put.Item.sk,structuredClone(t.Put.Item));}
   if(t.Update){const row=rows.get(t.Update.Key.pk+'|'+t.Update.Key.sk),v=t.Update.ExpressionAttributeValues;
    assert.equal(row.sequence,v[':old']);assert.equal(row.final,false);row.sequence=v[':next'];row.final=v[':final'];}
  }
  if(lost){lost=false;throw Error('lost acknowledgement');}return {};
 }} as unknown as DynamoDBDocumentClient;
 const inbox=new DynamoAdaptiveWorkerInbox(db,'local',hash('grant'),()=>1000001);
 const sample=()=>JSON.stringify(f.report);
 return {f,s,binding,rows,inbox,sample,writes:()=>writes,lose:()=>{lost=true;}};
}
test('bootstrap never returns a second claim, including a lost committed response',async()=>{
 const x=await setup();x.lose();await assert.rejects(x.inbox.claim(x.binding,signal),/lost/);
 assert.equal(x.writes(),1);await assert.rejects(x.inbox.claim(x.binding,signal),/conditional/);assert.equal(x.rows.size,1);
});
test('sample ACK follows cursor+sample transaction; exact replay only checks guards',async()=>{
 const x=await setup();await x.inbox.claim(x.binding,signal);
 const sha=await x.inbox.append(x.binding,x.sample(),signal),count=x.rows.size;
 assert.equal(await x.inbox.append(x.binding,x.sample(),signal),sha);assert.equal(x.rows.size,count);
 x.f.report.Progress.Telemetry.Steps++;await assert.rejects(x.inbox.append(x.binding,x.sample(),signal),/conflicting/);
});
test('lost sample write does not retry; duplicate delivery reconciles exact row',async()=>{
 const x=await setup();await x.inbox.claim(x.binding,signal);x.lose();
 await assert.rejects(x.inbox.append(x.binding,x.sample(),signal),/lost/);assert.equal(x.writes(),2);
 await x.inbox.append(x.binding,x.sample(),signal);assert.equal(x.rows.size,2);
});
test('out-of-order, regressing and after-final samples are refused',async()=>{
 const x=await setup();await x.inbox.claim(x.binding,signal);
 x.f.report.Progress.Telemetry.Sequence=1;await assert.rejects(x.inbox.append(x.binding,x.sample(),signal),/sequence/);
 x.f.report.Progress.Telemetry.Sequence=0;await x.inbox.append(x.binding,x.sample(),signal);
 x.f.report.Progress.Telemetry.Sequence=1;x.f.report.Progress.Telemetry.Steps=0;
 await assert.rejects(x.inbox.append(x.binding,x.sample(),signal),/counters/);
 x.f.report.Progress.Telemetry.Steps=100;x.f.report.Progress.Telemetry.ElapsedSeconds=2;x.f.report.Progress.Telemetry.Final=true;await x.inbox.append(x.binding,x.sample(),signal);
 x.f.report.Progress.Telemetry.Sequence=2;await assert.rejects(x.inbox.append(x.binding,x.sample(),signal),/sequence/);
});
test('cancelled snapshot and exhausted reporting bounds cannot claim or acknowledge',async()=>{
 const x=await setup();x.s.Cancelled=true;x.binding.snapshot.canonical=JSON.stringify(x.s);x.binding.snapshot.digest=hash(x.s);
 await assert.rejects(x.inbox.claim(x.binding,signal));await assert.rejects(x.inbox.guard(x.binding,signal));assert.equal(x.writes(),0);
 const y=await setup();y.binding.maximumSamples=129;await assert.rejects(y.inbox.claim(y.binding,signal));assert.equal(y.writes(),0);
});

test('final sample and exact result version share one guarded transaction',async()=>{
 const x=await setup(),d=x.f.d,sha256=hash('published result');
 const locator={key:'adaptive/'+d.campaign+'/'+d.epochId+'/results/'+d.token+'/'+sha256.slice(7)+'.json',
  version:'version-1',sha256,bytes:129};
 await x.inbox.claim(x.binding,signal);
 await assert.rejects(x.inbox.append(x.binding,x.sample(),signal,locator),/non-final sample/);
 x.f.report.Progress.Telemetry.Final=true;
 const ack=await x.inbox.append(x.binding,x.sample(),signal,locator);
 const sample=[...x.rows.values()].find(r=>r.sk==='SAMPLE#000');
 assert.deepEqual(JSON.parse(sample.result_canonical),locator);
 assert.equal(sample.result_digest,hash(locator));
 assert.notEqual(ack,sample.digest);
 assert.equal(x.writes(),2);
 await assert.rejects(x.inbox.append(x.binding,x.sample(),signal,{...locator,version:'version-2'}),/conflicting adaptive sample replay/);
 assert.equal(x.writes(),2);
});
