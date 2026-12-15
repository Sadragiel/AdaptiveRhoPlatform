/** Real C# controller + DynamoDB Local. No ECS/S3/STS or AWS access. */
import assert from 'node:assert/strict';
import {readFile,mkdir,readdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {AdaptiveTaskLifecycle,type AdaptiveTaskRuntime} from '../lib/adaptive-task-lifecycle.js';
import type {ECSClient,Task} from '@aws-sdk/client-ecs';

async function main(){
 const endpoint=process.argv[2];assert.equal(process.argv.length,3);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const root=resolve(__dirname,'../..'),dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll');
 const pins:Record<string,string>={};for(const name of (await readdir(dirname(dll))).filter(n=>n.endsWith('.dll')||n.endsWith('.deps.json')||n.endsWith('.runtimeconfig.json')).sort())
  pins[name]=contentHash(await readFile(join(dirname(dll),name)));
 const config={dotnet:process.env.ProgramFiles?join(process.env.ProgramFiles,'dotnet/dotnet.exe'):'/usr/bin/dotnet',dll,cwd:root,timeoutMs:10000,pins};
 const compute=adaptiveControllerProcess(config),signal=new AbortController().signal;
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const ddb=DynamoDBDocumentClient.from(raw),table='adaptive-session-local-'+Date.now(),campaign='local-adaptive-cas',grantHash='sha256:'+'c'.repeat(64);
 try{
  await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  const request=JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:campaign,Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:2,TaskAllocation:2,RestartLimit:3,ConfigurationHash:'sha256:'+'a'.repeat(64),EpochId:'initial',ExperimentId:'local-adaptive'},LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:10,DeadlineUnixSeconds:2000},Bounds:{MaximumWorkers:2,MinimumSamples:1,MovingWindow:2,CooldownWindows:0},MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100});
  const initial=JSON.parse(await compute(request,signal)).State,initialHash=contentHash(Buffer.from(JSON.stringify(initial)));
  assert.equal(initial.Bounds.MaximumWorkers,2);assert.equal(initial.Bounds.MinimumDistinguishedBits,2);
  const store=new AdaptiveSessionStore(ddb,table,compute,grantHash,()=>1000);
  await assert.rejects(store.create(request,signal)); // A correct plan cannot invent funding.
  // Explicit synthetic grant fixture, no real monthly debit, price estimate or funding claim.
  const grantKey={pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT'};
  await ddb.send(new PutCommand({TableName:table,Item:{...grantKey,grant_hash:grantHash,initial_session_hash:initialHash,funded:true,cancelled:false,maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:10,maximum_workers:2,deadline:2000}}));
  await store.create(request,signal);await assert.rejects(store.create(request,signal));
  const altered=JSON.parse(request);altered.Plan.Parameters.DistinguishedBits=4;
  await assert.rejects(store.create(JSON.stringify(altered),signal));
  const inspect=()=>store.inspect(campaign,signal);
  const command=async(op:string,fields:Record<string,unknown>={})=>{
   const before=await inspect(),state=JSON.parse(before.canonical);
   // Local PlanHash uses the real C# serializer, including computed ExecutionProfileHash.
   const planHash=contentHash(Buffer.from(JSON.stringify(state.Campaign.Boundary.Plan)));
   return {RequestId:`request-${state.Revision}`,ExpectedRevision:state.Revision,Operation:op,ExpectedPlanHash:planHash,NowUnixSeconds:1000,...fields};
  };
  const first=await command('reserve',{Token:'first',Partition:0});
  await assert.rejects(store.apply(campaign,first,signal));assert.equal((await inspect()).summary.starts,0);
  await ddb.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:1001}}));
  await assert.rejects(store.apply(campaign,first,signal));assert.equal((await inspect()).summary.starts,0);
  await ddb.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:1000}}));
  const races=await Promise.allSettled(Array.from({length:4},()=>store.apply(campaign,first,signal)));
  assert.equal(races.filter(r=>r.status==='fulfilled'&&!r.value.replayed).length,1);
  assert.equal((await inspect()).summary.starts,1);
  const global=async()=> (await ddb.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item!.active;
  assert.equal(await global(),1);
  const replay=await new AdaptiveSessionStore(ddb,table,compute,grantHash,()=>1000).apply(campaign,first,signal);
  assert.equal(replay.replayed,true);assert.equal(replay.reservation,null);
  await assert.rejects(store.apply(campaign,{...first,Partition:1},signal));
  const attach=await command('attach',{Token:'first',Fence:1,TaskId:'local/first'});
  await store.apply(campaign,attach,signal);
  const stop=await command('stopped',{Token:'first',Fence:1,TaskId:'local/first',ExitCode:137});
  // Real DB commit followed by lost response, not a mocked transaction outcome.
  let lose=true;const lossy={config:ddb.config,send:async(c:any,o:any)=>{const result=await ddb.send(c,o);if(lose&&c.constructor.name==='TransactWriteCommand'){lose=false;throw Error('injected lost committed response');}return result;}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(new AdaptiveSessionStore(lossy,table,compute,grantHash,()=>1000).apply(campaign,stop,signal));
  assert.equal(await global(),0);assert.equal((await inspect()).summary.reserve,100);
  assert.equal((await store.apply(campaign,stop,signal)).replayed,true);assert.equal(await global(),0);
  const replacement=await command('reserve',{Token:'replacement',Partition:0});
  const admitted=await store.apply(campaign,replacement,signal);assert.equal(admitted.reservation.Fence,2);assert.equal(await global(),1);
  // Simulated legacy task owns the second GLOBAL slot: a new adaptive partition is refused atomically.
  await ddb.send(new UpdateCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},UpdateExpression:'SET active = :n',ExpressionAttributeValues:{':n':2}}));
  const other=await command('reserve',{Token:'other',Partition:1});await assert.rejects(store.apply(campaign,other,signal));
  assert.equal((await inspect()).summary.starts,2);
  await ddb.send(new UpdateCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},UpdateExpression:'SET active = :n',ExpressionAttributeValues:{':n':1}}));
  await ddb.send(new UpdateCommand({TableName:table,Key:grantKey,UpdateExpression:'SET cancelled = :yes',ExpressionAttributeValues:{':yes':true}}));
  await assert.rejects(store.apply(campaign,other,signal));
  // Cancellation forbids new work, but does not prevent reconciling/cleaning existing work.
  await store.apply(campaign,await command('attach',{Token:'replacement',Fence:2,TaskId:'local/replacement'}),signal);
  await store.apply(campaign,await command('stopped',{Token:'replacement',Fence:2,TaskId:'local/replacement',ExitCode:137}),signal);
  assert.equal(await global(),0);assert.equal((await inspect()).summary.active,0);
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(compute(request,cancelled.signal));
  await assert.rejects(adaptiveControllerProcess({...config,pins:{...pins,'AdaptiveRho.Parallel.dll':'sha256:'+'0'.repeat(64)}})(request,signal));
  // New opt-in observation path, using the SAME C# reducer and atomic DB row.
  const observedCampaign='local-adaptive-observed',observedRequest=JSON.parse(request);
  observedRequest.Plan.CampaignId=observedCampaign;observedRequest.Plan.Parameters.WorkerCount=1;
  observedRequest.TelemetryPolicy={MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500};
  const observedInitial=JSON.parse(await compute(JSON.stringify(observedRequest),signal)).State;
  assert.equal(observedInitial.SchemaVersion,'14B.adaptive-session.2');
  const observedGrant={pk:`ADAPTIVE_CAMPAIGN#${observedCampaign}`,sk:'GRANT'};
  await ddb.send(new PutCommand({TableName:table,Item:{...observedGrant,grant_hash:grantHash,
   initial_session_hash:contentHash(Buffer.from(JSON.stringify(observedInitial))),funded:true,cancelled:false,
   maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:10,maximum_workers:2,deadline:2000}}));
  let now=1000;
  const observedStore=()=>new AdaptiveSessionStore(ddb,table,compute,grantHash,()=>now);
  await observedStore().create(JSON.stringify(observedRequest),signal);
  const observedCommand=async(op:string,fields:Record<string,unknown>={})=>{
   const state=JSON.parse((await observedStore().inspect(observedCampaign,signal)).canonical);
   return {RequestId:`observed-${state.Revision}`,ExpectedRevision:state.Revision,Operation:op,
    ExpectedPlanHash:contentHash(Buffer.from(JSON.stringify(state.Campaign.Boundary.Plan))),NowUnixSeconds:now,...fields};
  };
  await observedStore().apply(observedCampaign,await observedCommand('reserve',{Token:'observed-worker',Partition:0}),signal);
  await observedStore().apply(observedCampaign,await observedCommand('attach',{Token:'observed-worker',Fence:1,TaskId:'local/observed-worker'}),signal);
  const observe=async(sequence:number,steps:number)=>{
   const state=JSON.parse((await observedStore().inspect(observedCampaign,signal)).canonical),plan=state.Campaign.Boundary.Plan;
   return observedCommand('observe',{ExecutionProfileHash:plan.Parameters.ExecutionProfileHash,Observation:{SchemaVersion:'14B.telemetry-round.1',
    ObservedAtUnixMilliseconds:now*1000,EstimatedCostUsd:0.0001,Reports:[{TaskId:'local/observed-worker',GeneratedAtUnixMilliseconds:now*1000,
     Progress:{PlanHash:contentHash(Buffer.from(JSON.stringify(plan))),Token:'observed-worker',Fence:1,Partition:0,LogicalPartitions:2,
      Telemetry:{Sequence:sequence,ExperimentId:plan.Parameters.ExperimentId,ConfigurationHash:plan.Parameters.ConfigurationHash,
       ElapsedSeconds:sequence+1,Steps:steps,SubmittedPoints:steps/8,QueueDepth:0,QueueCapacity:100,LeaseRetries:0,Failures:0,
       InformativeCollisions:0,UninformativeCollisions:0,MemoryBytes:1000,StoreSubmissions:sequence+1,StoreLatencyMilliseconds:(sequence+1)*10,Final:false}}}]}});
  };
  const baseline=await observe(0,800);
  await observedStore().apply(observedCampaign,baseline,signal);
  now=1001;const measured:Record<string,unknown>=await observe(1,1600);
  const observationRaces=await Promise.allSettled(Array.from({length:4},()=>observedStore().apply(observedCampaign,measured,signal)));
  assert.equal(observationRaces.filter(r=>r.status==='fulfilled'&&!r.value.replayed).length,1);
  let measuredState=JSON.parse((await observedStore().inspect(observedCampaign,signal)).canonical);
  assert.equal(measuredState.LastMetricSequence,1);assert.equal(measuredState.Window.at(-1).Steps,800);
  assert.equal(measuredState.Window.at(-1).ObservationComplete,true);assert.equal(measuredState.Telemetry.BaselineUnixMilliseconds,1001000);
  now=1002;const lostObservation=await observe(2,2400);lose=true;
  await assert.rejects(new AdaptiveSessionStore(lossy,table,compute,grantHash,()=>now).apply(observedCampaign,lostObservation,signal));
  assert.equal((await observedStore().apply(observedCampaign,lostObservation,signal)).replayed,true);
  measuredState=JSON.parse((await observedStore().inspect(observedCampaign,signal)).canonical);
  assert.equal(measuredState.LastMetricSequence,2);assert.equal(measuredState.Window.at(-1).Steps,800);assert.equal(await global(),1);
  await ddb.send(new UpdateCommand({TableName:table,Key:observedGrant,UpdateExpression:'SET cancelled = :yes',ExpressionAttributeValues:{':yes':true}}));
  now=1003;await assert.rejects(observedStore().apply(observedCampaign,await observe(3,3200),signal));
  await observedStore().apply(observedCampaign,await observedCommand('stopped',{Token:'observed-worker',Fence:1,TaskId:'local/observed-worker',ExitCode:137}),signal);
  assert.equal(await global(),0);
  // Real C#/DynamoDB admission + MOCK ECS. No AWS endpoint or compute is used.
  const lifecycleCampaign='local-adaptive-lifecycle',lifecycleToken='00000000-0000-0000-0000-000000000002',account='0'.repeat(12);
  const runtime:AdaptiveTaskRuntime={cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
   taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,imageDigest:'sha256:'+'a'.repeat(64),
   codeRevision:'b'.repeat(40),workerDllSha256:'sha256:'+'c'.repeat(64),taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
   executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
   bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30};
  const lifecycleRequest=structuredClone(observedRequest);lifecycleRequest.Plan.CampaignId=lifecycleCampaign;
  const lifecycleInitial=JSON.parse(await compute(JSON.stringify(lifecycleRequest),signal)).State;
  const lifecycleGrant={pk:`ADAPTIVE_CAMPAIGN#${lifecycleCampaign}`,sk:'GRANT'};
  await ddb.send(new PutCommand({TableName:table,Item:{...lifecycleGrant,grant_hash:grantHash,
   initial_session_hash:contentHash(Buffer.from(JSON.stringify(lifecycleInitial))),funded:true,cancelled:false,
   maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:10,maximum_workers:2,deadline:2000,
   adaptive_launch_enabled:false,runtime_hash:contentHash(Buffer.from(JSON.stringify(runtime))),maximum_task_seconds:60}}));
  const lifecycleStore=new AdaptiveSessionStore(ddb,table,compute,grantHash,()=>now);
  await lifecycleStore.create(JSON.stringify(lifecycleRequest),signal);
  await ddb.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:now}}));
  await lifecycleStore.apply(lifecycleCampaign,{RequestId:'lifecycle-reserve',ExpectedRevision:0,Operation:'reserve',
   ExpectedPlanHash:contentHash(Buffer.from(JSON.stringify(lifecycleInitial.Campaign.Boundary.Plan))),NowUnixSeconds:now,Token:lifecycleToken,Partition:0},signal);
  const taskArn=runtime.cluster.replace(':cluster/',':task/')+'/'+'b'.repeat(32),sdkCalls:string[]=[];let mockTask:Task|undefined;
  const mockEcs={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{
   sdkCalls.push(c.constructor.name);
   if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:runtime.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',
    taskRoleArn:runtime.taskRole,executionRoleArn:runtime.executionRole,runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
    containerDefinitions:[{name:'worker',essential:true,image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${runtime.imageDigest}`}]} };
   if(c.constructor.name==='RunTaskCommand'){
    mockTask={taskArn,clusterArn:runtime.cluster,taskDefinitionArn:runtime.taskDefinition,startedBy:lifecycleToken,cpu:'1024',memory:'2048',launchType:'FARGATE',lastStatus:'RUNNING',
     createdAt:new Date(now*1000),tags:c.input.tags,containers:[{name:'worker',imageDigest:runtime.imageDigest,lastStatus:'RUNNING'}]};
    throw Error('injected lost mock ECS reply');
   }
   if(c.constructor.name==='ListTasksCommand')return {taskArns:mockTask?[taskArn]:[]};
   if(c.constructor.name==='DescribeTasksCommand')return {tasks:mockTask?[mockTask]:[]};
   if(c.constructor.name==='StopTaskCommand')return {};
   throw Error('unexpected mock ECS command');
  }} as unknown as ECSClient;
  const lifecycle=()=>new AdaptiveTaskLifecycle(mockEcs,lifecycleStore,runtime,()=>now);
  const lifecycleInput={key:`adaptive/${lifecycleCampaign}/initial/inputs/${'d'.repeat(64)}.json`,version:'local-fixture',sha256:'sha256:'+'d'.repeat(64),bytes:200};
  await assert.rejects(lifecycle().launch(lifecycleCampaign,lifecycleToken,lifecycleInput,signal)); // no launch grant
  await ddb.send(new UpdateCommand({TableName:table,Key:lifecycleGrant,UpdateExpression:'SET adaptive_launch_enabled = :yes',ExpressionAttributeValues:{':yes':true}}));
  await assert.rejects(lifecycle().launch(lifecycleCampaign,lifecycleToken,lifecycleInput,signal)); // old watchdog cannot admit adaptive work
  await ddb.send(new UpdateCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},UpdateExpression:'SET adaptive_version = :v, adaptive_last_success = :old',
   ExpressionAttributeValues:{':v':'14B.adaptive-watchdog.1',':old':now-91}}));
  await assert.rejects(lifecycle().launch(lifecycleCampaign,lifecycleToken,lifecycleInput,signal)); // fresh legacy heartbeat does not refresh adaptive readiness
  assert.equal(sdkCalls.filter(c=>c==='RunTaskCommand').length,0);
  await ddb.send(new UpdateCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},UpdateExpression:'SET adaptive_last_success = :now',ExpressionAttributeValues:{':now':now}}));
  await assert.rejects(lifecycle().launch(lifecycleCampaign,lifecycleToken,lifecycleInput,signal)); // committed intent then lost MOCK ECS reply
  assert.equal(sdkCalls.filter(c=>c==='RunTaskCommand').length,1);
  await assert.rejects(lifecycle().launch(lifecycleCampaign,lifecycleToken,lifecycleInput,signal)); // no resend
  assert.equal(sdkCalls.filter(c=>c==='RunTaskCommand').length,1);
  assert.equal(await lifecycle().discover(lifecycleCampaign,lifecycleToken,signal),'ACTIVE');assert.equal(await global(),1);
  const dispatch=await lifecycleStore.inspectEffect(lifecycleCampaign,'DISPATCH',lifecycleToken,signal);assert.ok(dispatch);
  await ddb.send(new UpdateCommand({TableName:table,Key:lifecycleGrant,UpdateExpression:'SET cancelled = :yes',ExpressionAttributeValues:{':yes':true}}));
  assert.equal(await lifecycle().reconcile(lifecycleCampaign,lifecycleToken,taskArn,signal),'STOP_REQUESTED');assert.equal(await global(),1);
  assert.equal(sdkCalls.filter(c=>c==='StopTaskCommand').length,1);
  mockTask={...mockTask!,lastStatus:'STOPPED',containers:[{name:'worker',imageDigest:runtime.imageDigest,lastStatus:'STOPPED',exitCode:137}]};
  assert.equal(await lifecycle().reconcile(lifecycleCampaign,lifecycleToken,taskArn,signal),'STOPPED');assert.equal(await global(),0);
  const lifecycleFinal=JSON.parse((await lifecycleStore.inspect(lifecycleCampaign,signal)).canonical);
  assert.equal(lifecycleFinal.Campaign.Starts[0].Outcome,2);assert.equal(lifecycleFinal.Campaign.Starts.length,1);
  assert.equal((await lifecycleStore.inspect(lifecycleCampaign,signal)).summary.reserve,100);
  const hostSourcePins:Record<string,string>={};
  for(const file of ['infra/lib/adaptive-session-store.ts','infra/lib/adaptive-task-lifecycle.ts','infra/lib/adaptive-watchdog.ts',
   'infra/lib/durable-execution.ts','infra/scripts/verify-adaptive-session-local.ts','schemas/v14b/adaptive-task-dispatch.schema.json'])
   hostSourcePins[file]=contentHash(await readFile(join(root,file)));
  const report={result:'PASS',realCSharpController:true,realDynamoDbLocal:true,syntheticGrantAndFaults:true,awsCalls:0,hostSourcePins,
   missingFundingBlocked:true,missingWatchdogBlocked:true,concurrentWriters:4,reservationWinners:1,lostCommitReconciled:true,
   replacementFence:2,noRefund:true,sharedGlobalCapacityRespected:true,cancellationBlocked:true,pinnedRuntimeFiles:Object.keys(pins).length,
   observationSessionVersion:'14B.adaptive-session.2',observationRaceWinners:1,observationLostCommitReconciled:true,
   observationCounterDelta:800,observationFundingCancellationEnforced:true,
   realDynamoDbMockEcsLifecycle:true,adaptiveWatchdogReadinessRequired:true,adaptiveLaunchFlagRequired:true,
   mockEcsDispatches:1,mockEcsLostReplyRecovered:true,mockEcsStops:1,lifecycleReservationNotRefunded:true,
   finalLocalReservations:(await inspect()).summary.starts,finalLocalActive:0,finalLocalGlobal:0,controllerRuntimePins:pins};
  const output=join(root,'artifacts/step14b','adaptive-session-local-'+Date.now());await mkdir(output,{recursive:true});
  await writeFile(join(output,'verification.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  await writeFile(join(output,'observation-round.json'),JSON.stringify(measured.Observation,null,2)+'\n',{flag:'wx'});
  await writeFile(join(output,'mock-ecs-dispatch.json'),dispatch.canonical+'\n',{flag:'wx'});
  console.log(JSON.stringify({...report,controllerRuntimePins:undefined,hostSourcePins:undefined,artifact:output}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e?.message);process.exitCode=1;});
