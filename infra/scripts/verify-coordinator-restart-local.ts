import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { DurableAdmission, BoundedLauncher, Admission } from '../lib/durable-execution.js';
import { workKey, WorkMessage } from '../lib/cloud-worker-contract.js';

// Real local DynamoDB; launcher/callback/artifact ports deliberately simulated.
// No default credential chain and no AWS endpoints, client construction or calls.
async function main(){
 const [endpoint,mode]=process.argv.slice(2);assert.equal(process.argv.length,4);
 assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);assert.ok(['create','create-lost-reservation','resume'].includes(mode));
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,
  credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 try{
  for(let n=0;;n++){try{await raw.send(new ListTablesCommand({Limit:1}));break;}catch(e){if(n===30)throw e;await delay(250);}}
  const actualDoc=DynamoDBDocumentClient.from(raw);
  let lostReservationResponse=false;
  const doc={async send(command:any){
   const response=await actualDoc.send(command);
   if(mode==='create-lost-reservation'&&!lostReservationResponse
    &&command.input.TransactItems?.some((t:any)=>t.Put?.Item?.sk?.startsWith('LAUNCH#'))){
    lostReservationResponse=true;throw new Error('injected lost reservation response after committed transaction');
   }
   return response;
  }} as unknown as DynamoDBDocumentClient;
  const ledger=new DurableAdmission(doc),clock=()=>Math.floor(Date.now()/1000);
  const work={experimentId:'coordinator-restart-local',taskClass:'execution' as const,configurationHash:`sha256:${'a'.repeat(64)}`};
  const message:WorkMessage={...work,taskToken:'synthetic-local-only-token'};
  const artifact={key:`${workKey(work)}/objects/${'b'.repeat(64)}`,sha256:`sha256:${'b'.repeat(64)}`,versionId:'local-only',bytes:2};
  const table='adaptive-rho-dev-control-metadata';
  const get=async(pk:string,sk:string)=>(await doc.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}))).Item!;
  let launchCalls=0,heartbeatCalls=0,failedCallbacks=0,expired=false;
  const launched=new Set<string>();
  const launcher={async launch(id:string,token:string){
   launchCalls++;if(mode!=='resume')throw new Error('injected crash after reservation before launch');
   const arn='arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/'+createHash('sha256').update(token).digest('hex').slice(0,32);
   // Deterministic simulated ECS idempotency; not evidence of real ECS behavior.
   launched.add(arn);await ledger.attach(id,token,arn);
  }} as unknown as BoundedLauncher;
  const callbacks={async heartbeat(){heartbeatCalls++;if(expired)throw Object.assign(new Error('synthetic expired token'),{name:'TaskDoesNotExist'});},
   async complete(){assert.fail('no scientific results in this test');},async fail(){failedCallbacks++;}};
  const artifacts={async get(){assert.fail('no scientific artifact read expected');return Buffer.alloc(0);},async put(){assert.fail('no artifact writes expected');return artifact;}};
  const sfn={async send(){assert.fail('no AWS workflow calls expected');}} as unknown as SFNClient;
  const fresh=()=>new ExecutionCoordinator(doc,ledger,launcher,artifacts,callbacks,sfn);
  if(mode!=='resume'){
   await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',
    AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}],
    KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}]}));
   const now=clock();
   const admission:Admission={work,clusterArn:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',month:new Date(now*1000).toISOString().slice(0,7),deadline:now+900,
    envelope:{version:'14A.1',region:'us-east-1',environment:'dev',imageDigest:`sha256:${'c'.repeat(64)}`,maxTaskStarts:3,maxConcurrentTasks:2,
     taskDeadlineSeconds:300,stopGraceSeconds:60,vcpu:1,memoryGiB:2,overheadMicroUsd:100000,maximumMicroUsd:1000000},
    rates:{id:'synthetic-local-rates',validUntilEpochSeconds:now+3600,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2}};
   await ledger.register(admission,now,{artifact,workflowArn:`arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${work.experimentId}`});
   await ledger.recordHeartbeat(now);
   await assert.rejects(fresh().capture(message,now),mode==='create'?/injected crash/:/lost reservation response/);
   const row=await get(`CALLBACK#${work.experimentId}`,'EXECUTION'),slot=await ledger.slot(work.experimentId,row.launch0);
   assert.equal(slot.status,'RESERVED');assert.equal(slot.task_arn,undefined);assert.equal((await ledger.inspect(work.experimentId)).starts,1);
   assert.equal(launchCalls,mode==='create'?1:0);
   assert.equal(lostReservationResponse,mode==='create-lost-reservation');
   console.log(JSON.stringify({mode,passed:true,realDynamoDB:true,reservationPersisted:true,lostReservationResponse,launchCalls,starts:1,cloudCalls:false}));return;
  }
  const before=await get(`CALLBACK#${work.experimentId}`,'EXECUTION');assert.ok(before.launch0&&before.launch1);
  const initial=await ledger.inspect(work.experimentId);assert.equal(initial.starts,1);
  const monthlyBefore=await get(`MONTH#${initial.admission.month}`,'EXECUTION_RESERVATIONS');
  // Emulator/container and Node process restarted by the PowerShell harness.
  await ledger.recordHeartbeat(clock());assert.equal(await fresh().tick(work.experimentId,clock()),'pending');
  const stable=await get(`CALLBACK#${work.experimentId}`,'EXECUTION');
  assert.equal(stable.launch0,before.launch0);assert.equal(stable.launch1,before.launch1);
  assert.equal((await ledger.inspect(work.experimentId)).starts,2);assert.equal(launched.size,2);
  const requestsAfterResume=launchCalls;
  const duplicates=await Promise.allSettled(Array.from({length:8},()=>fresh().capture(message,clock())));
  // Concurrent DynamoDB transaction conflicts may reject individual deliveries;
  // callers must redeliver/reconcile. They must never create extra reservations.
  assert.ok(duplicates.some(r=>r.status==='fulfilled'));
  for(const r of duplicates)if(r.status==='rejected')assert.equal(r.reason.name,'TransactionCanceledException');
  assert.equal(await fresh().capture(message,clock()),'pending'); // delayed replay
  const after=await get(`CALLBACK#${work.experimentId}`,'EXECUTION');
  assert.equal(after.launch0,before.launch0);assert.equal(after.launch1,before.launch1);
  assert.equal(after.attempt0,1);assert.equal(after.attempt1,1);
  assert.equal((await ledger.inspect(work.experimentId)).starts,2);assert.equal(launchCalls,requestsAfterResume);
  assert.deepEqual(await get(`MONTH#${initial.admission.month}`,'EXECUTION_RESERVATIONS'),monthlyBefore);
  expired=true;
  await assert.rejects(fresh().capture({...message,taskToken:'synthetic-expired-token'},clock()),{name:'TaskDoesNotExist'});
  assert.equal((await get(`CALLBACK#${work.experimentId}`,'EXECUTION')).task_token,message.taskToken);
  expired=false;
  // Injected future clock, explicitly NOT a real900second delay or cloud timeout.
  assert.equal(await fresh().tick(work.experimentId,initial.admission.deadline),'failed');
  assert.equal(failedCallbacks,1);assert.equal((await ledger.inspect(work.experimentId)).cancelled,true);
  assert.equal(await fresh().tick(work.experimentId,initial.admission.deadline+1),'failed');
  assert.equal(failedCallbacks,1);assert.equal(launchCalls,requestsAfterResume);
  await assert.rejects(fresh().capture(message,clock()),/cancelled/);
  console.log(JSON.stringify({mode,passed:true,persistedAcrossRestart:true,duplicates:8,
   rejectedConflicts:duplicates.filter(r=>r.status==='rejected').length,starts:2,simulatedUniqueTasks:launched.size,
   unchangedReservation:true,expiredTokenPreserved:true,deadlineReplay:true,heartbeatCalls,cloudCalls:false,
   limitations:'simulated ECS/callbacks; delayed replay logical, deadline clock injected; no scientific computation'}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(JSON.stringify({failed:true,error:e.name,message:e.message}));process.exitCode=1;});
