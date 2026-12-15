/** Actual C# + DynamoDB Local. ECS, S3, clock, telemetry and money are synthetic.
 * Exercises cold controller host ticks, immutable input and real journal CAS. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {Readable} from 'node:stream';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand} from '@aws-sdk/lib-dynamodb';
import type {ECSClient,Task} from '@aws-sdk/client-ecs';
import type {S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {AdaptiveTaskLifecycle} from '../lib/adaptive-task-lifecycle.js';
import {DynamoAdaptiveInboxReader} from '../lib/adaptive-inbox-reader.js';
import {DynamoAdaptiveWorkerInbox} from '../lib/adaptive-worker-inbox.js';
import {DynamoAdaptiveTickJournal} from '../lib/adaptive-controller-journal.js';
import {AdaptiveControllerInputs} from '../lib/adaptive-controller-input.js';
import {boundAdaptiveController} from '../lib/adaptive-controller-host.js';
import {controllerFixture} from '../test/fixtures/adaptive-controller.js';
import {instrumentLocalDynamoCost} from './support/local-dynamo-cost-trace.js';
import {adaptiveOperatingEstimate} from '../lib/adaptive-operating-estimate.js';
const hash=(x:unknown)=>contentHash(Buffer.from(JSON.stringify(x)));
async function main(){
 assert([3,4].includes(process.argv.length));const traceCosts=process.argv.length===4;
 if(traceCosts)assert(['--cost-trace','--cost-trace-eight-samples','--operating-cost-policy'].includes(process.argv[3]));
 const operating=process.argv[3]==='--operating-cost-policy';
 const maximumSamples=operating||process.argv[3]==='--cost-trace-eight-samples'?8:16;
 const intervalSeconds=operating?10:1;
 const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b','adaptive-controller-local-'+Date.now());await mkdir(out);
 const save=(name:string,obj:unknown)=>writeFile(join(out,name+'.json'),JSON.stringify(obj,null,2),{flag:'wx'}),signal=new AbortController().signal;
 const f=await controllerFixture(),scope=f.scope;scope.campaign='local-controller-'+Date.now();scope.maximumStarts=8;scope.maximumTicks=16;scope.maximumSamples=maximumSamples;
 if(operating){
  const raw=await readFile(join(root,'configs/adaptive-operating-budget-review-20260917.json'));
  scope.cost={evidenceHash:contentHash(raw),...adaptiveOperatingEstimate(JSON.parse(raw.toString())).cost};
  scope.maximumTicks=8;scope.progressIntervalMilliseconds=10000;
 }
 const raw=new DynamoDBClient({region:'us-east-1',endpoint,maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}}),
  untracedDb=DynamoDBDocumentClient.from(raw),table='adaptive-controller-'+Date.now();
 const tracing=traceCosts?await instrumentLocalDynamoCost(untracedDb):undefined,db=tracing?.client??untracedDb;
 const dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),pins:Record<string,string>={};
 for(const n of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));
 const processor=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 let now=1000;const clock=()=>now,clockMs=()=>now*1000;
 const sessions=()=>new AdaptiveSessionStore(db,table,processor,scope.grantHash,clock);
 const state=async()=>JSON.parse((await sessions().inspect(scope.campaign,signal)).canonical);
 const health=()=>db.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:now,adaptive_last_success:now,adaptive_version:'14B.adaptive-watchdog.1'}}));
 try{
  await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:scope.campaign,
   Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:1,TaskAllocation:2,RestartLimit:3,ConfigurationHash:scope.configurationHash,EpochId:'initial',ExperimentId:scope.sourceExperimentId},
   LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:8,DeadlineUnixSeconds:2000},Bounds:{MaximumWorkers:2,MinimumSamples:operating?3:1,MovingWindow:operating?3:2,CooldownWindows:operating?2:0,
    ...(operating?{ReservedOverheadPolicy:{SchemaVersion:'14B.reserved-overhead-policy.1',FixedReservedMicroUsd:scope.cost.fixedMicroUsd,MaximumMicroUsd:scope.cost.maximumMicroUsd,EvidenceHash:scope.cost.evidenceHash}}:{})},
   MaximumReservedMicroUsd:scope.cost.maximumMicroUsd,PerStartReserveMicroUsd:scope.cost.perStartMicroUsd,
   TelemetryPolicy:{MinimumWindowMilliseconds:intervalSeconds*1000,MaximumAgeMilliseconds:intervalSeconds*4000,AlignmentToleranceMilliseconds:500}};
  const initial=JSON.parse(await processor(JSON.stringify(request),signal)).State;scope.initialSessionHash=hash(initial);const scopeHash=hash(scope);await save('scope',scope);await save('create',request);
  await db.send(new PutCommand({TableName:table,Item:{pk:`ADAPTIVE_CAMPAIGN#${scope.campaign}`,sk:'GRANT',grant_hash:scope.grantHash,initial_session_hash:scope.initialSessionHash,
   funded:true,cancelled:false,maximum_micro_usd:scope.cost.maximumMicroUsd,per_start_micro_usd:scope.cost.perStartMicroUsd,maximum_starts:8,maximum_workers:2,deadline:2000,adaptive_launch_enabled:true,
   runtime_hash:hash(scope.runtime),maximum_task_seconds:60,maximum_progress_samples:maximumSamples,progress_interval_ms:intervalSeconds*1000,controller_scope_hash:scopeHash,controller_execution_arn:scope.executionArn}}));
  await sessions().create(JSON.stringify(request),signal);await health();
  const tasks=new Map<string,Task>(),ecsCalls:any[]=[],objects=new Map<string,{bytes:Buffer;version:string}>(),s3Calls:any[]=[];
  const ecs={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,o:any)=>{
   o.abortSignal.throwIfAborted();ecsCalls.push({command:c.constructor.name,input:c.input});const r=scope.runtime;
   if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:r.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',
    taskRoleArn:r.taskRole,executionRoleArn:r.executionRole,runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
    containerDefinitions:[{name:'worker',essential:true,image:`${'0'.repeat(12)}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${r.imageDigest}`}]} };
   if(c.constructor.name==='RunTaskCommand'){
    const arn=r.cluster.replace(':cluster/',':task/')+'/'+c.input.startedBy.replaceAll('-','');assert.ok(!tasks.has(arn));
    const t:Task={taskArn:arn,clusterArn:r.cluster,taskDefinitionArn:r.taskDefinition,startedBy:c.input.startedBy,cpu:'1024',memory:'2048',launchType:'FARGATE',
     lastStatus:'RUNNING',createdAt:new Date(now*1000),tags:c.input.tags,containers:[{name:'worker',imageDigest:r.imageDigest,lastStatus:'RUNNING'}]};tasks.set(arn,t);return {tasks:[t]};
   }
   if(c.constructor.name==='DescribeTasksCommand')return {tasks:c.input.tasks.map((a:string)=>tasks.get(a))};throw Error('unexpected ECS fixture call');
  }} as unknown as ECSClient;
  let loseInput=true;
  const s3={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,o:any)=>{
   o.abortSignal.throwIfAborted();s3Calls.push({command:c.constructor.name,key:c.input.Key});const found=objects.get(c.input.Key);
   if(c.constructor.name==='HeadObjectCommand'){if(!found)throw Object.assign(Error('absent'),{name:'NotFound',$metadata:{httpStatusCode:404}});return {VersionId:found.version,ContentLength:found.bytes.length,ServerSideEncryption:'AES256'};}
   if(c.constructor.name==='GetObjectCommand'){assert.ok(found);assert.equal(c.input.VersionId,found.version);return {VersionId:found.version,ContentLength:found.bytes.length,Body:Readable.from([found.bytes])};}
   assert.equal(c.constructor.name,'PutObjectCommand');assert.equal(c.input.IfNoneMatch,'*');assert.equal(found,undefined);
   const item={bytes:Buffer.from(c.input.Body),version:'synthetic-v'+(objects.size+1)};objects.set(c.input.Key,item);
   if(loseInput){loseInput=false;throw Error('injected lost committed input ACK');}return {VersionId:item.version,ServerSideEncryption:'AES256',ChecksumSHA256:c.input.ChecksumSHA256};
  }} as unknown as S3Client;
  let token=0;
  const tick=async(sequence:number,client=db)=>{
   const store=sessions(),journal=new DynamoAdaptiveTickJournal(client,table,scope,scopeHash,clock),inputs=new AdaptiveControllerInputs(s3,scope,f.f.input);
   const handler=boundAdaptiveController(scope,scopeHash,{sessions:store,tasks:new AdaptiveTaskLifecycle(ecs,store,scope.runtime,clock),
    inbox:new DynamoAdaptiveInboxReader(db,table,scope),inputForPlan:(p,s)=>inputs.forPlan(p,s),collect:async()=>{throw Error('synthetic failed fixture must not accept science');}},journal,clockMs,
    ()=>`00000000-0000-0000-0000-${String(++token).padStart(12,'0')}`);
   return handler({schemaVersion:'14B.adaptive-tick-request.1',executionArn:scope.executionArn,sequence},f.context,signal);
  };
  let lostComplete=false;const lossy={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);
   if(!lostComplete&&c.constructor.name==='TransactWriteCommand'&&c.input.TransactItems[0].Update){lostComplete=true;throw Error('injected lost journal completion ACK');}return result;}} as unknown as DynamoDBDocumentClient;
  const results:any[]=[await tick(0,lossy)];assert.equal(lostComplete,true);assert.equal(tasks.size,1);
  const replay=await tick(0);assert.equal(replay.replayed,true);assert.equal(tasks.size,1);await save('replay',replay);
  const before=await state(),first=before.Campaign.Starts[0],taskId=[...tasks.keys()][0],effect=await sessions().inspectEffect(scope.campaign,'DISPATCH',first.Token,signal);assert.ok(effect);
  const d=JSON.parse(effect.canonical),inbox=new DynamoAdaptiveWorkerInbox(db,table,scope.grantHash,clockMs);
  const binding=async()=>({dispatch:effect.canonical,snapshot:await sessions().inspect(scope.campaign,signal),taskId,maximumSamples,progressIntervalMilliseconds:intervalSeconds*1000});
  await inbox.claim(await binding(),signal);
  for(const [sequence,steps]of [800,1600,2400,2480].entries()){
   now=1000+(sequence+1)*intervalSeconds;await health();const p=(await state()).Campaign.Boundary.Plan;
   const sample={TaskId:taskId,GeneratedAtUnixMilliseconds:clockMs(),Progress:{PlanHash:d.planHash,Token:d.token,Fence:1,Partition:0,LogicalPartitions:2,
    Telemetry:{Sequence:sequence,ExperimentId:p.Parameters.ExperimentId,ConfigurationHash:p.Parameters.ConfigurationHash,ElapsedSeconds:(sequence+1)*intervalSeconds,Steps:steps,SubmittedPoints:steps/8,
     QueueDepth:0,QueueCapacity:100,LeaseRetries:0,Failures:0,InformativeCollisions:0,UninformativeCollisions:0,MemoryBytes:1000,StoreSubmissions:sequence+1,StoreLatencyMilliseconds:(sequence+1)*10,Final:false}}};
   await inbox.append(await binding(),JSON.stringify(sample),signal);results.push(await tick(sequence+1));await save('sample-'+sequence,sample);
  }
  const pending=await state();assert.equal(pending.Campaign.Boundary.Pending.Target.Parameters.WorkerCount,2);await save('pending',pending);
  now=1000+5*intervalSeconds;await health();assert.equal((await tick(5)).status,'draining');assert.equal(tasks.size,1);
  Object.assign(tasks.get(taskId)!,{lastStatus:'STOPPED',containers:[{name:'worker',imageDigest:scope.runtime.imageDigest,lastStatus:'STOPPED',exitCode:137}]});
  now=1000+6*intervalSeconds;await health();results.push(await tick(6));assert.equal(tasks.size,3);const scaled=await state();await save('scaled',scaled);
  assert.equal(scaled.Campaign.Boundary.Plan.Parameters.WorkerCount,2);assert.equal(scaled.Campaign.Starts.filter((t:any)=>!t.TaskStopped).length,2);
  await tick(6);assert.equal(tasks.size,3);assert.equal(objects.size,2); // One immutable input per epoch, reused by both partitions.
  now=1000+7*intervalSeconds;await health();if(!operating)results.push(await tick(7));assert.equal(tasks.size,3);
  const journal=()=>new DynamoAdaptiveTickJournal(db,table,scope,scopeHash,clock),key={scopeHash,executionArn:scope.executionArn,sequence:operating?7:8,owner:f.context.awsRequestId};
  const race=await Promise.allSettled([journal().begin(key,signal),journal().begin({...key,owner:'00000000-0000-0000-0000-000000000002'},signal)]);
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(journal().begin({...key,sequence:key.sequence+1},signal));await assert.rejects(journal().begin(key,signal));
  // Explicit cleanup of MOCK task states; no StopTask or AWS operation. Real
  // store/controller retain failed attempts and do not refund reservations.
  for(const t of tasks.values())Object.assign(t,{lastStatus:'STOPPED',containers:[{name:'worker',imageDigest:scope.runtime.imageDigest,lastStatus:'STOPPED',exitCode:137}]});
  const life=new AdaptiveTaskLifecycle(ecs,sessions(),scope.runtime,clock);
  for(const t of (await state()).Campaign.Starts.filter((t:any)=>!t.TaskStopped))await life.reconcile(scope.campaign,t.Token,(await state()).Tasks.find((b:any)=>b.Token===t.Token).TaskId,signal);
  if(operating){
   // Fault/safety injection through the trusted LOCAL store only, outside the
   // host-tick cost sequence. It is not an actual invoice or a worker authority.
   const snapshot=await sessions().inspect(scope.campaign,signal),s=JSON.parse(snapshot.canonical),p=s.Campaign.Boundary.Plan;
   const safetyCommand={RequestId:'local-full-cost-stop',ExpectedRevision:s.Revision,Operation:'observe',ExpectedPlanHash:hash(p),NowUnixSeconds:now,
    ExecutionProfileHash:p.Parameters.ExecutionProfileHash,Observation:{SchemaVersion:'14B.telemetry-round.1',ObservedAtUnixMilliseconds:clockMs(),
     EstimatedCostUsd:scope.cost.maximumMicroUsd*0.95/1e6,Reports:[]}};
   await assert.rejects(sessions().apply(scope.campaign,{...safetyCommand,Observation:{...safetyCommand.Observation,EstimatedCostUsd:s.LastEstimatedCostUsd-0.000001}},signal));
   await assert.rejects(sessions().apply(scope.campaign,{...safetyCommand,Observation:{...safetyCommand.Observation,ObservedAtUnixMilliseconds:clockMs()-10000}},signal));
   assert.equal((await sessions().inspect(scope.campaign,signal)).digest,snapshot.digest);
   await sessions().apply(scope.campaign,safetyCommand,signal);
   assert.equal((await state()).Campaign.Boundary.Stopped,true);
   assert.equal((await sessions().apply(scope.campaign,safetyCommand,signal)).replayed,true);
   const stopped=await state();
   await assert.rejects(sessions().apply(scope.campaign,{RequestId:'after-hard-stop',ExpectedRevision:stopped.Revision,Operation:'reserve',
    ExpectedPlanHash:hash(p),NowUnixSeconds:now,Token:'forbidden-start',Partition:0},signal));
   assert.equal(tasks.size,3);await save('safety-full-stop',await state());
  }
  const end=await state();await sessions().apply(scope.campaign,{RequestId:'local-cleanup',ExpectedRevision:end.Revision,Operation:'cancel',ExpectedPlanHash:hash(end.Campaign.Boundary.Plan),NowUnixSeconds:now,Reason:'local-fixture-complete'},signal);
  const final=await state(),global=(await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item;
  assert.ok(global);assert.equal(global.active,0);assert.equal(final.Campaign.Starts.length,3);assert.ok(final.Campaign.Starts.every((t:any)=>t.TaskStopped&&t.Outcome===2));
  for(const [index,item]of [...objects].entries())await save('input-'+index,{key:item[0],version:item[1].version,sha256:contentHash(item[1].bytes),bundle:JSON.parse(item[1].bytes.toString())});
  await save('ticks',results);await save('session',final);await save('ecs-calls',ecsCalls);await save('s3-calls',s3Calls);
  const sourcePins:Record<string,string>={};for(const name of ['adaptive-controller-host','adaptive-controller-scope','adaptive-controller-journal','adaptive-controller-input','adaptive-campaign-tick','adaptive-task-lifecycle','adaptive-session-store'])sourcePins['infra/lib/'+name+'.ts']=contentHash(await readFile(join(root,'infra/lib/'+name+'.ts')));
  const proof={status:'PASS_LOCAL_ADAPTIVE_CONTROLLER_HOST',awsCalls:0,syntheticEcsS3TimeTelemetryMoney:true,scienceSuccess:false,sourcePins,controllerPins:pins,
   desiredWorkers:[1,2],maximumSamples,operatingCostPolicy:operating,progressIntervalMilliseconds:intervalSeconds*1000,cost:scope.cost,
   actualControllerSequences:operating?[0,1,2,3,4,5,6]:[0,1,2,3,4,5,6,7],unresolvedClaimedSequence:key.sequence,attempts:3,epochInputs:2,duplicateDidNotDispatch:true,journalRaceWinners:1,lostCommittedInputAckReconciled:true,lostCommittedJournalAckReconciled:lostComplete,
   unresolvedTickRefused:true,activeReservations:0,reservedMicroUsd:3*scope.cost.perStartMicroUsd,reservationIsBilledCost:false};
  const safety=operating?{full95StopAndReplay:true,regressedCostRefused:true,staleObservationRefused:true,newStartAfterStopRefused:true,
   trustedLocalSafetyInjection:true}:null;
  assert.equal(final.Campaign.Starts.reduce((total:number,t:any)=>total+t.ReservedMicroUsd,0),proof.reservedMicroUsd);
  if(tracing)await save('local-cost-trace',tracing.report());
  await save('verification',{...proof,safety});console.log(JSON.stringify({out,...proof,safety,costTrace:!!tracing}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
