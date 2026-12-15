/** Actual C# decisions/CAS and DynamoDB Local; SYNTHETIC time, telemetry, ECS and
 * funding. Proves the orchestration transition, NOT cloud or scientific speedup. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand} from '@aws-sdk/lib-dynamodb';
import type {ECSClient,Task} from '@aws-sdk/client-ecs';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {AdaptiveTaskLifecycle,type AdaptiveTaskRuntime} from '../lib/adaptive-task-lifecycle.js';
import {DynamoAdaptiveWorkerInbox} from '../lib/adaptive-worker-inbox.js';
import {DynamoAdaptiveInboxReader} from '../lib/adaptive-inbox-reader.js';
import {observeAdaptiveInbox} from '../lib/adaptive-inbox-observer.js';
import {admitAdaptiveOwners} from '../lib/adaptive-owner-admission.js';
import {adaptiveCampaignTick} from '../lib/adaptive-campaign-tick.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

const hash=(o:unknown)=>contentHash(Buffer.from(JSON.stringify(o)));
async function main(){
 const endpoint=process.argv[2];assert.equal(process.argv.length,3);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b',`adaptive-observer-local-${Date.now()}`);
 await mkdir(out,{recursive:true});const signal=new AbortController().signal;
 const save=(name:string,value:unknown)=>writeFile(join(out,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
 const dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),pins:Record<string,string>={};
 for(const name of(await readdir(dirname(dll))).filter(n=>n.endsWith('.dll')||n.endsWith('.deps.json')||n.endsWith('.runtimeconfig.json')).sort())
  pins[name]=contentHash(await readFile(join(dirname(dll),name)));
 const compute=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const db=DynamoDBDocumentClient.from(raw),table=`adaptive-observer-local-${Date.now()}`,campaign='local-observer-'+Date.now(),grantHash='sha256:'+'c'.repeat(64);
 let now=1000;const clock=()=>now,clockMs=()=>now*1000;
 const store=(client=db)=>new AdaptiveSessionStore(client,table,compute,grantHash,clock);
 const inspect=()=>store().inspect(campaign,signal),reader=()=>new DynamoAdaptiveInboxReader(db,table,{maximumSamples:16,progressIntervalMilliseconds:1000});
 const state=async()=>JSON.parse((await inspect()).canonical);
 const global=async()=>(await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item?.active??0;
 const health=()=>db.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:now,adaptive_last_success:now,adaptive_version:'14B.adaptive-watchdog.1'}}));
 try{
  await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  const account='0'.repeat(12),runtime:AdaptiveTaskRuntime={cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
   taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,imageDigest:'sha256:'+'d'.repeat(64),
   codeRevision:'b'.repeat(40),workerDllSha256:'sha256:'+'e'.repeat(64),taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
   executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
   bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30};
  const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:campaign,
   Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:1,TaskAllocation:2,RestartLimit:3,ConfigurationHash:'sha256:'+'a'.repeat(64),EpochId:'initial',ExperimentId:'local-observer'},
   LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:8,DeadlineUnixSeconds:2000},
   Bounds:{MaximumWorkers:2,MinimumSamples:1,MovingWindow:2,CooldownWindows:0},MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100,
   TelemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}};
  const initial=JSON.parse(await compute(JSON.stringify(request),signal)).State;
  await save('create',request);
  await db.send(new PutCommand({TableName:table,Item:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT',grant_hash:grantHash,initial_session_hash:hash(initial),funded:true,cancelled:false,
   maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:8,maximum_workers:2,deadline:2000,adaptive_launch_enabled:true,runtime_hash:hash(runtime),
   maximum_task_seconds:60,maximum_progress_samples:16,progress_interval_ms:1000}}));
  await store().create(JSON.stringify(request),signal);await health();
  const mockTasks=new Map<string,Task>(),calls:any[]=[];
  const ecs={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,options:any)=>{
   options.abortSignal.throwIfAborted();calls.push({command:c.constructor.name,input:c.input});
   if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:runtime.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',
    taskRoleArn:runtime.taskRole,executionRoleArn:runtime.executionRole,runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
    containerDefinitions:[{name:'worker',essential:true,image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${runtime.imageDigest}`}]} };
   if(c.constructor.name==='RunTaskCommand'){
    assert.equal(c.input.count,1);assert.equal(c.input.startedBy,c.input.clientToken);
    const token=c.input.startedBy,taskArn=runtime.cluster.replace(':cluster/',':task/')+'/'+token.replaceAll('-','');
    assert.ok(!mockTasks.has(taskArn));const task:Task={taskArn,clusterArn:runtime.cluster,taskDefinitionArn:runtime.taskDefinition,startedBy:token,cpu:'1024',memory:'2048',
     launchType:'FARGATE',lastStatus:'RUNNING',createdAt:new Date(now*1000),tags:c.input.tags,containers:[{name:'worker',imageDigest:runtime.imageDigest,lastStatus:'RUNNING'}]};
    mockTasks.set(taskArn,task);return {tasks:[task]};
   }
   if(c.constructor.name==='DescribeTasksCommand')return {tasks:c.input.tasks.map((arn:string)=>mockTasks.get(arn))};
   throw Error('unexpected mock ECS call: '+c.constructor.name);
  }} as unknown as ECSClient;
  const lifecycle=()=>new AdaptiveTaskLifecycle(ecs,store(),runtime,clock);
  let tokenSequence=0;const tokenFactory=()=>`00000000-0000-0000-0000-${String(++tokenSequence).padStart(12,'0')}`;
  const inputForPlan=async(p:any)=>({key:`adaptive/${campaign}/${p.Parameters.EpochId}/inputs/${'f'.repeat(64)}.json`,version:'synthetic-input-version',sha256:'sha256:'+'f'.repeat(64),bytes:200});
  const admit=()=>admitAdaptiveOwners(store(),lifecycle(),campaign,inputForPlan,signal,clock,tokenFactory);
  const tick=()=>adaptiveCampaignTick({sessions:store(),tasks:lifecycle(),inbox:reader(),inputForPlan,estimatedCostMicroUsd:async()=>100,
   collect:async()=>{throw Error('synthetic failure fixture must not accept science');}},campaign,signal,clockMs,tokenFactory);
  const initialTick=await tick();assert.equal(initialTick.status,'progress');assert.ok(initialTick.admission);
  const first=initialTick.admission;assert.equal(first.launched.length,1);assert.equal(await global(),1);await save('admission-initial',first);
  const token=first.launched[0].token,taskId=[...mockTasks.keys()][0],effect=await store().inspectEffect(campaign,'DISPATCH',token,signal);assert.ok(effect);
  const dispatch=JSON.parse(effect.canonical),inbox=new DynamoAdaptiveWorkerInbox(db,table,grantHash,clockMs);
  const binding=async()=>({dispatch:effect.canonical,snapshot:await inspect(),taskId,maximumSamples:16,progressIntervalMilliseconds:1000});
  const bootstrap=await inbox.claim(await binding(),signal);await save('bootstrap',JSON.parse(bootstrap));
  for(const [sequence,steps]of [800,1600,2400,2480].entries()){
   now=1000+sequence;await health();
   const before=await state(),p=before.Campaign.Boundary.Plan;
   const report={TaskId:taskId,GeneratedAtUnixMilliseconds:clockMs(),Progress:{PlanHash:dispatch.planHash,Token:token,Fence:1,Partition:0,LogicalPartitions:2,
    Telemetry:{Sequence:sequence,ExperimentId:p.Parameters.ExperimentId,ConfigurationHash:p.Parameters.ConfigurationHash,ElapsedSeconds:sequence+1,Steps:steps,
     SubmittedPoints:steps/8,QueueDepth:0,QueueCapacity:100,LeaseRetries:0,Failures:0,InformativeCollisions:0,UninformativeCollisions:0,
     MemoryBytes:1000,StoreSubmissions:sequence+1,StoreLatencyMilliseconds:(sequence+1)*10,Final:false}}};
   await inbox.append(await binding(),JSON.stringify(report),signal);await save(`sample-${sequence}`,report);
   let lost=false;const lossy={config:db.config,send:async(c:any,o:any)=>{const r=await db.send(c,o);
    if(sequence===2&&!lost&&c.constructor.name==='TransactWriteCommand'){lost=true;throw Error('injected lost committed observer ACK');}return r;
   }} as unknown as DynamoDBDocumentClient;
   // Fresh host/store/reader on EVERY poll; no in-memory baseline is authoritative.
   const pass=await observeAdaptiveInbox(store(lossy),reader(),campaign,100,signal,clockMs);await save(`observer-${sequence}`,pass);
   assert.equal(pass.status,sequence===2?'reconciled':'applied');assert.equal(lost,sequence===2);
   await save(`command-${before.Revision}`,{SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:before,Command:pass.command});
   if(sequence===1||sequence===2)assert.equal((await state()).Window.at(-1).Steps,800);
  }
  const pending=await state();await save('pending',pending);
  assert.equal(pending.Campaign.Boundary.Plan.Parameters.WorkerCount,1);
  assert.equal(pending.Campaign.Boundary.Pending.Target.Parameters.WorkerCount,2);
  assert.equal((await admit()).status,'closed');assert.equal(calls.filter(c=>c.command==='RunTaskCommand').length,1);
  assert.equal((await observeAdaptiveInbox(store(),reader(),campaign,100,signal,clockMs)).status,'draining');
  assert.equal((await tick()).status,'draining');assert.equal(calls.filter(c=>c.command==='RunTaskCommand').length,1);
  const apply=async(operation:string,extra:Record<string,unknown>={})=>{
   const s=await state(),command={RequestId:'boundary-'+s.Revision,ExpectedRevision:s.Revision,Operation:operation,
    ExpectedPlanHash:hash(s.Campaign.Boundary.Plan),NowUnixSeconds:now,...extra};
   await save(`command-${s.Revision}`,{SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:s,Command:command});
   return store().apply(campaign,command,signal);
  };
  const mockStop=(arn:string)=>{const t=mockTasks.get(arn)!;mockTasks.set(arn,{...t,lastStatus:'STOPPED',
   containers:[{name:'worker',imageDigest:runtime.imageDigest,lastStatus:'STOPPED',exitCode:137}]});};
  const stop=async(arn:string)=>{const t=mockTasks.get(arn)!;mockStop(arn);
   assert.equal(await lifecycle().reconcile(campaign,t.startedBy!,arn,signal),'STOPPED');};
  // No fabricated science success: explicit synthetic failure ends the old epoch.
  // The host tick now performs observed stop -> close -> activate -> fill target,
  // with no manual invocation of those production transitions in this fixture.
  mockStop(taskId);const scaledTick=await tick();await save('scaled-tick',scaledTick);
  assert.equal(scaledTick.status,'progress');assert.ok(scaledTick.admission);
  const activated=await state();await save('activated',activated);
  assert.equal(activated.Campaign.Boundary.Plan.Parameters.WorkerCount,2);
  assert.notEqual(activated.Campaign.Boundary.Plan.Parameters.ExecutionProfileHash,dispatch.executionProfileHash);
  const second=scaledTick.admission;await save('admission-scaled',second);assert.equal(second.launched.length,2);assert.equal(await global(),2);
  assert.deepEqual(second.launched.map(t=>t.partition),[0,1]);assert.equal((await admit()).status,'at-target');
  assert.equal(calls.filter(c=>c.command==='RunTaskCommand').length,3);
  const repeat=await tick();assert.equal(repeat.status,'progress');assert.equal(repeat.admission?.status,'at-target');
  assert.equal(calls.filter(c=>c.command==='RunTaskCommand').length,3);
  for(const [arn,t]of mockTasks)if(t.lastStatus!=='STOPPED')await stop(arn);
  await apply('close',{Succeeded:false,Reason:'synthetic-fixture-complete'});
  const final=await inspect();await save('session',JSON.parse(final.canonical));await save('mock-ecs-calls',calls);
  assert.equal(final.summary.active,0);assert.equal(await global(),0);assert.equal(final.summary.reserve,300);assert.equal(final.summary.starts,3);
  const sourcePins:Record<string,string>={};
  for(const name of ['infra/lib/adaptive-inbox-reader.ts','infra/lib/adaptive-inbox-observer.ts','infra/lib/adaptive-owner-admission.ts','infra/lib/adaptive-session-store.ts',
   'infra/lib/adaptive-task-lifecycle.ts','infra/lib/adaptive-worker-inbox.ts','infra/lib/adaptive-campaign-tick.ts','infra/scripts/verify-adaptive-observer-local.ts'])
   sourcePins[name]=contentHash(await readFile(join(root,name)));
  const evidence={status:'PASS_LOCAL_ADAPTIVE_OBSERVER',realCSharp:true,realDynamoDbLocal:true,syntheticTimeTelemetryEcsFunding:true,awsCalls:0,
   targetBefore:1,targetAfter:2,dispatchesBefore:1,dispatchesAfter:2,admissionBlockedUntilBoundary:true,coldObserverEachPoll:true,automaticBoundaryAndAdmission:true,
   lostCommittedObservationReconciled:true,totalAttempts:3,active:0,global:0,reservedSyntheticMicroUsd:300,scienceSuccess:false,sourcePins,controllerRuntimePins:pins};
  await save('verification',evidence);console.log(JSON.stringify({...evidence,sourcePins:undefined,controllerRuntimePins:undefined,out}));
 }finally{raw.destroy();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
