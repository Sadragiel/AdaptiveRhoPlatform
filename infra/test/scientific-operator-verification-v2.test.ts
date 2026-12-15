import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {scientificOperatorMutationsV2} from '../lib/scientific-operator-mutations-v2.js';
import {scientificOperatorVerificationV2} from '../lib/scientific-operator-verification-v2.js';
import {inspectScientificOperatorPlanV2,scientificOperatorPhasesV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {scientificDynamoItemBytesUpperV2} from '../lib/scientific-dynamo-size-v2.js';
import {dynamoReadHalfUnitsV2,dynamoWriteUnitsV2} from '../lib/scientific-request-volume-v2.js';
function plan():ScientificOperatorPlanV2{
 const c=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 return {schema:'14B.operator-plan.1',executionName:'verification-fixture',reviewedCostEvidenceHash:'sha256:'+'c'.repeat(64),reviewedDeploymentEvidenceHash:'sha256:'+'d'.repeat(64),
 budget:{envelope:c.envelope,rates:c.rates,validator:c.validator,launch:c.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000}};
}
async function fixture(){
 const p=plan(),now=p.budget.launch.deadline-72000,rows=new Map<string,any>(),calls:string[]=[],config={region:async()=> 'us-east-1',maxAttempts:async()=>1};let execution:any;
 const trace:any[]=[];
 const key=(k:any)=>`${k.pk}|${k.sk}`;
 const ddb:any={config,send:async(c:any)=>{calls.push(c.constructor.name);
  if(c.constructor.name==='GetCommand'){assert.equal(c.input.ConsistentRead,true);const item=structuredClone(rows.get(key(c.input.Key)));trace.push({kind:'get',item});return {Item:item};}
  assert.equal(c.constructor.name,'TransactWriteCommand');
  // Test-only transaction recorder, NOT an emulator of DynamoDB conditions.
  const actions:any[]=[];
  for(const item of c.input.TransactItems){const kind=Object.keys(item)[0],op=item[kind],k=key(op.Item??op.Key),before=structuredClone(rows.get(k));if(item.Put)rows.set(k,structuredClone(item.Put.Item));if(item.Update){const u=item.Update;rows.set(k,{...u.Key,reserved_micro_usd:(rows.get(k)?.reserved_micro_usd??0)+u.ExpressionAttributeValues[':delta']});}actions.push({kind,before,after:structuredClone(rows.get(k))});}
  trace.push({kind:'transaction',actions});
  return {};
 }};
 const sfn:any={config,send:async(c:any)=>{calls.push(c.constructor.name);if(c.constructor.name==='StartExecutionCommand'){execution={...c.input,executionArn:inspectScientificOperatorPlanV2(p,now).executionArn,status:'RUNNING',startDate:new Date(now*1000)};return {executionArn:execution.executionArn};}
  assert.equal(c.constructor.name,'DescribeExecutionCommand');return structuredClone(execution);
 }};
 const signal=new AbortController().signal,mutate=scientificOperatorMutationsV2({ddb,sfn},signal,()=>now),verify=scientificOperatorVerificationV2({ddb,sfn},signal,()=>now);
 for(const phase of scientificOperatorPhasesV2)await mutate(p,phase);
 calls.length=0;return {p,now,rows,calls,trace,config,ddb,sfn,verify,setExecution:(v:any)=>{execution={...execution,...v};}};
}

test('operator funding trace includes condition checks and sizes each item, not each API envelope',async t=>{
 const f=await fixture(),transactions=f.trace.filter(x=>x.kind==='transaction');
 assert.equal(transactions.length,3);
 const actions=transactions.flatMap(x=>x.actions);
 assert.equal(actions.filter(x=>x.kind==='ConditionCheck').length,4);
 assert.equal(actions.filter(x=>x.kind==='Put').length,5);
 assert.equal(actions.filter(x=>x.kind==='Update').length,1);
 const size=(x:any)=>x===undefined?0:scientificDynamoItemBytesUpperV2(x);
 const gets=f.trace.filter(x=>x.kind==='get');
 const strongReadHalfUnits=gets.reduce((n,x)=>n+dynamoReadHalfUnitsV2(size(x.item),1,'strong'),0);
 const writeUnits=actions.filter(x=>x.kind!=='ConditionCheck').reduce((n,x)=>n+dynamoWriteUnitsV2(Math.max(size(x.before),size(x.after)),1,true),0);
 const conditionReadHalfUnits=actions.filter(x=>x.kind==='ConditionCheck').reduce((n,x)=>n+dynamoReadHalfUnitsV2(size(x.before),1,'transactional'),0);
 assert.equal(writeUnits,22);assert.equal(conditionReadHalfUnits,16);
 t.diagnostic(JSON.stringify({scope:'three-funding-mutations-only',getCalls:gets.length,strongReadHalfUnits,transactionCalls:3,writeUnits,conditionReadHalfUnits}));
 f.trace.length=0;
 for(const phase of scientificOperatorPhasesV2)await f.verify(f.p,phase);
 assert(f.trace.every(x=>x.kind==='get'));assert.equal(f.trace.length,24);
});
test('real writer records verify at all four phases with reads only; no workflow pre-binding',async()=>{
 const f=await fixture();for(const phase of scientificOperatorPhasesV2)await f.verify(f.p,phase);
 assert(f.calls.every(c=>['GetCommand','DescribeExecutionCommand'].includes(c)));
 assert(![...f.rows.keys()].some(k=>k.endsWith('|WORKFLOW')));
});
test('expired campaign remains readable but cannot pass mutation admission',async()=>{
 const f=await fixture(),now=f.p.budget.launch.deadline+86400;
 assert.throws(()=>inspectScientificOperatorPlanV2(f.p,now));
 const verify=scientificOperatorVerificationV2(f,new AbortController().signal,()=>now);
 for(const phase of scientificOperatorPhasesV2)await verify(f.p,phase);
 assert(f.calls.every(c=>['GetCommand','DescribeExecutionCommand'].includes(c)));
});
test('offline real writer funding rows have explicit full-item billing sizes',async t=>{
 const f=await fixture();assert.equal(f.rows.size,6);
 const report=[...f.rows.values()].map(row=>{
  const bytes=scientificDynamoItemBytesUpperV2(row);
  assert(bytes>0&&bytes<409600);
  return {kind:row.pk.split('#')[0],bytes,strongReadHalfUnits:dynamoReadHalfUnitsV2(bytes,1,'strong'),transactionalWriteUnits:dynamoWriteUnitsV2(bytes,1,true)};
 });
 assert.equal(new Set(report.map(r=>r.kind)).size,6);
 t.diagnostic(JSON.stringify({scope:'initial-funding-rows-only',rows:report}));
});
test('fixed registration campaign state remains in two read blocks at maximum attempt field lengths',async t=>{
 const f=await fixture(),row=structuredClone([...f.rows.values()].find(r=>r.pk.startsWith('SCIENTIFIC_CAMPAIGN#')));
 const decoded=JSON.parse(row.canonical);
 // Size-only envelope: all false booleans intentionally overstate a valid
 // eight-attempt ledger (which allows only two un-stopped owners).
 decoded.state.attempts=Array.from({length:8},(_,i)=>({id:String(i)+'x'.repeat(127),stage:'generation',
  taskArn:`arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${String(i).padStart(32,'0')}`,stopped:false}));
 decoded.state.cancelled=false;row.canonical=JSON.stringify(decoded);row.revision=Number.MAX_SAFE_INTEGER-1;
 const bytes=scientificDynamoItemBytesUpperV2(row);
 assert(bytes>4096&&bytes<=8192);assert.equal(dynamoReadHalfUnitsV2(bytes,1,'strong'),4);
 t.diagnostic(JSON.stringify({scope:'fixed-registration-size-only-envelope',bytes,assumption:'only existing writer fields; fixed registration, at most eight attempts'}));
});
test('each funding record corruption and missing admission blocks verification without writes',async()=>{
 for(const [prefix,field,value]of [['SCIENTIFIC_VALIDATOR_GRANT','slots',7],['SCIENTIFIC_OBSERVER_GRANT','remaining_services_micro_usd',649999],['SCIENTIFIC_LAUNCH_GRANT','funded',false],['ADMISSION','registration_hash','wrong']] as const){
  const f=await fixture(),row=[...f.rows.entries()].find(([k])=>k.startsWith(prefix+'#'))![1];row[field]=value;
  await assert.rejects(f.verify(f.p,'fund-launch'));assert(f.calls.every(c=>c==='GetCommand'));
 }
});
test('map attribute order is irrelevant but approved plan changes are rejected',async()=>{
 const f=await fixture();for(const row of f.rows.values())for(const field of ['plan','allocation'])if(row[field])row[field]=Object.fromEntries(Object.entries(row[field]).reverse());
 await f.verify(f.p,'fund-launch');const changed=structuredClone(f.p);changed.budget.envelope.stages.generation.imageDigest='sha256:'+'e'.repeat(64);
 await assert.rejects(f.verify(changed,'register'),/registration differs/);
});
test('wrong input, execution identity, failed status and start time are not successful submissions',async()=>{
 for(const change of [{input:'{}'},{executionArn:'wrong'},{stateMachineArn:'wrong'},{status:'FAILED'},{startDate:new Date(0)},{startDate:new Date(NaN)}]){
  const f=await fixture();f.setExecution(change);await assert.rejects(f.verify(f.p,'start-parent'),/unconfirmed/);
  assert(f.calls.every(c=>['GetCommand','DescribeExecutionCommand'].includes(c)));
 }
});
test('exact running execution tolerates measured provider clock skew while rejecting later timestamps',async()=>{
 const f=await fixture();
 f.setExecution({startDate:new Date(f.now*1000+2884)});
 await f.verify(f.p,'start-parent');
 f.setExecution({startDate:new Date((f.now+4)*1000)});
 await assert.rejects(f.verify(f.p,'start-parent'),/unconfirmed/);
 assert(f.calls.every(c=>['GetCommand','DescribeExecutionCommand'].includes(c)));
});
test('SDK retry/region and aborted signal fail before any read',async()=>{
 const f=await fixture();f.config.maxAttempts=async()=>2;await assert.rejects(f.verify(f.p,'register'),/no-retry/);assert.equal(f.calls.length,0);
 f.config.maxAttempts=async()=>1;f.config.region=async()=> 'eu-central-1';await assert.rejects(f.verify(f.p,'register'),/regional/);assert.equal(f.calls.length,0);
 const control=new AbortController();control.abort();const verify=scientificOperatorVerificationV2({ddb:f.ddb,sfn:f.sfn},control.signal,()=>f.now);await assert.rejects(verify(f.p,'register'));assert.equal(f.calls.length,0);
});
test('monthly total can include other admissions but cannot underfund this campaign or exceed cap',async()=>{
 const f=await fixture(),month=[...f.rows.entries()].find(([k])=>k.startsWith('MONTH#'))![1];month.reserved_micro_usd=2000000;await f.verify(f.p,'register');
 for(const value of [0,4000001,NaN]){month.reserved_micro_usd=value;await assert.rejects(f.verify(f.p,'register'),/monthly/);}
});
