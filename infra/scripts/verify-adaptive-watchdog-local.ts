/** Actual C#/DynamoDB Local; ECS, time and funded money deliberately synthetic.
 * No AWS credentials/provider, start workflow, funding or cloud account calls. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand} from '@aws-sdk/lib-dynamodb';
import type {ECSClient,Task} from '@aws-sdk/client-ecs';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {AdaptiveTaskLifecycle} from '../lib/adaptive-task-lifecycle.js';
import {adaptiveWatchdogHostTick,type AdaptiveWatchdogScope} from '../lib/adaptive-watchdog-host.js';
import {preRegistryWatchdogTick,boundedRegisteredClient} from '../lib/adaptive-registered-hosts.js';
import {controllerFixture} from '../test/fixtures/adaptive-controller.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
async function main(){
 assert.equal(process.argv.length,3);const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b','adaptive-watchdog-local-'+Date.now());await mkdir(out);
 const save=(name:string,value:unknown)=>writeFile(join(out,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});
 const table='adaptive-rho-dev-control-metadata',signal=new AbortController().signal;
 const raw=new DynamoDBClient({region:'us-east-1',endpoint,maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},
  requestHandler:{connectionTimeout:2000,requestTimeout:5000}}),db=DynamoDBDocumentClient.from(raw);
 const f=await controllerFixture(),r=f.scope.runtime,campaign='local-watchdog-'+Date.now(),grant=f.scope.grantHash,token='00000000-0000-0000-0000-000000000001';
 const dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),pins:Record<string,string>={};
 for(const n of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));
 const processor=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 let now=1000,omitInventory=false,failure='';const calls:any[]=[],tasks=new Map<string,Task>();
 const sessions=()=>new AdaptiveSessionStore(db,table,processor,grant,()=>now);
 const state=async()=>JSON.parse((await sessions().inspect(campaign,signal)).canonical);
 const health=async()=>(await db.send(new GetCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},ConsistentRead:true}))).Item;
 const ecs={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,o:any)=>{
  o.abortSignal.throwIfAborted();calls.push({at:now,command:c.constructor.name,input:c.input});
  if(failure==='denied')throw Object.assign(Error('injected read denied'),{name:'AccessDeniedException'});
  if(c.constructor.name==='ListTasksCommand'){
   if(failure==='pages')return {taskArns:[],nextToken:'repeat'};
   if(omitInventory)return {taskArns:[]};
   return {taskArns:[...tasks].filter(([_,t])=>c.input.desiredStatus==='STOPPED'?t.lastStatus==='STOPPED':t.lastStatus!=='STOPPED').map(([a])=>a)};
  }
  if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:r.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',taskRoleArn:r.taskRole,executionRoleArn:r.executionRole,
   runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},containerDefinitions:[{name:'worker',essential:true,image:`${'0'.repeat(12)}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${r.imageDigest}`}]} };
  if(c.constructor.name==='RunTaskCommand'){
   const arn=r.cluster.replace(':cluster/',':task/')+'/'+token.replaceAll('-','');assert.equal(tasks.size,0);
   const task:Task={taskArn:arn,clusterArn:r.cluster,taskDefinitionArn:r.taskDefinition,startedBy:token,createdAt:new Date(now*1000),cpu:'1024',memory:'2048',launchType:'FARGATE',
    lastStatus:'RUNNING',tags:c.input.tags,containers:[{name:'worker',imageDigest:r.imageDigest,lastStatus:'RUNNING'}]};tasks.set(arn,task);return {tasks:[task]};
  }
  if(c.constructor.name==='DescribeTasksCommand')return {tasks:c.input.tasks.map((a:string)=>tasks.get(a))};
  if(c.constructor.name==='StopTaskCommand'){assert.equal(tasks.get(c.input.task)!.lastStatus,'RUNNING');tasks.get(c.input.task)!.lastStatus='STOPPING';return {task:tasks.get(c.input.task)};}
  throw Error('unexpected ECS fixture call');
 }} as unknown as ECSClient;
 try{
  await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  const preTick=()=>{const budget={remaining:320,denied:false};return preRegistryWatchdogTick(boundedRegisteredClient(db,'watchdog','db',signal,budget),
   boundedRegisteredClient(ecs,'watchdog','ecs',signal,budget),r.cluster,now,signal);};
  const pre=await preTick();assert.equal(pre.adaptiveReady,false);const preHealth=await health();
  assert.equal(preHealth!.last_success,now);assert.equal(preHealth!.adaptive_last_success,undefined);await save('pre-registry',{result:pre,health:preHealth});
  const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:campaign,
   Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:1,TaskAllocation:2,RestartLimit:3,ConfigurationHash:f.scope.configurationHash,EpochId:'initial',ExperimentId:f.scope.sourceExperimentId},
   LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:4,DeadlineUnixSeconds:2000},Bounds:{MaximumWorkers:2},
   MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100,TelemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}};
  const initial=JSON.parse(await processor(JSON.stringify(request),signal)).State;
  const scope:AdaptiveWatchdogScope={schemaVersion:'14B.adaptive-watchdog-scope.1',cluster:r.cluster,functionVersion:'1',
   functionArn:`arn:aws:lambda:us-east-1:${'0'.repeat(12)}:function:adaptive-rho-dev-adaptive-watchdog:1`,campaigns:[{campaign,grantHash:grant,initialSessionHash:hash(initial),runtime:r}]};
  await save('scope',scope);await save('create',request);
  await db.send(new PutCommand({TableName:table,Item:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT',grant_hash:grant,initial_session_hash:hash(initial),funded:true,cancelled:false,
   maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:4,maximum_workers:2,deadline:2000,adaptive_launch_enabled:true,runtime_hash:hash(r),maximum_task_seconds:r.taskSeconds}}));
  await sessions().create(JSON.stringify(request),signal);
  const tick=()=>adaptiveWatchdogHostTick(ecs,db,processor,scope,hash(scope),now,signal);
  const results:any[]=[await tick()]; // Actual new host advertises initial readiness.
  const before=await state();await sessions().apply(campaign,{RequestId:'fixture-reserve',ExpectedRevision:before.Revision,Operation:'reserve',ExpectedPlanHash:hash(before.Campaign.Boundary.Plan),NowUnixSeconds:now,Token:token,Partition:0},signal);
  await new AdaptiveTaskLifecycle(ecs,sessions(),r,()=>now).launch(campaign,token,{key:`adaptive/${campaign}/initial/inputs/${f.scope.sourceBundleHash.slice(7)}.json`,version:'synthetic-v1',sha256:f.scope.sourceBundleHash,bytes:f.f.input.length},signal);
  const arn=[...tasks.keys()][0];await save('active',await state());await save('task-before',tasks.get(arn));
  const activeHealth=await health();omitInventory=true;
  await assert.rejects(preTick(),/unregistered adaptive owner active/);assert.deepEqual(await health(),activeHealth);omitInventory=false;
  now=1001;results.push(await tick());assert.equal(calls.filter(c=>c.command==='StopTaskCommand').length,0);
  // No controller tick ever runs. Even if ECS listing omits the owner, the
  // independent watchdog follows its durable binding and enforces the deadline.
  omitInventory=true;now=1061;const expired=await tick();results.push(expired);assert.equal(expired.reconciledUnlisted,1);assert.deepEqual(expired.stopRequested,[arn]);
  const stopping=await state();await save('stopping',stopping);assert.equal(stopping.Cancelled,true);assert.equal(stopping.Campaign.Starts[0].TaskStopped,false);
  assert.equal(calls.filter(c=>c.command==='StopTaskCommand').length,1);
  now=1062;results.push(await tick());assert.equal(calls.filter(c=>c.command==='StopTaskCommand').length,1);
  Object.assign(tasks.get(arn)!,{lastStatus:'STOPPED',containers:[{name:'worker',imageDigest:r.imageDigest,lastStatus:'STOPPED',exitCode:137}]});
  now=1063;omitInventory=false;results.push(await tick());const final=await state();await save('session',final);await save('task-after',tasks.get(arn));
  assert.equal(final.Campaign.Starts[0].TaskStopped,true);assert.equal(final.Campaign.Starts[0].Outcome,2);
  assert.equal(final.Campaign.Starts[0].ReservedMicroUsd,100);
  const global=(await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item;assert.equal(global!.active,0);
  const healthy=await health();await save('health',healthy);assert.equal(healthy!.last_success,1063);assert.equal(healthy!.adaptive_last_success,1063);
  const unknown=arn.slice(0,-32)+'f'.repeat(32);tasks.set(unknown,{taskArn:unknown,taskDefinitionArn:r.taskDefinition,lastStatus:'RUNNING',tags:[]});
  now=1064;await assert.rejects(tick(),/watchdog failures/);assert.deepEqual(await health(),healthy);tasks.delete(unknown);
  failure='pages';now=1065;await assert.rejects(tick(),/repeated/);assert.deepEqual(await health(),healthy);
  failure='denied';now=1066;const at=calls.length;await assert.rejects(tick(),/denied/);assert.equal(calls.length-at,1);assert.deepEqual(await health(),healthy);
  failure='';now=1062;await assert.rejects(tick());assert.deepEqual(await health(),healthy); // Clock regression cannot overwrite health.
  const sourcePins:Record<string,string>={};for(const name of ['adaptive-watchdog-host','adaptive-registered-hosts','durable-execution','scientific-watchdog-v2','epoch-watchdog','adaptive-task-lifecycle','adaptive-session-store'])sourcePins['infra/lib/'+name+'.ts']=contentHash(await readFile(join(root,'infra/lib/'+name+'.ts')));
  const proof={status:'PASS_LOCAL_ADAPTIVE_WATCHDOG_HOST',awsCalls:0,syntheticEcsTimeMoney:true,controllerTicks:0,sourcePins,controllerPins:pins,
   stoppedWithoutController:true,reconciledUnlisted:true,stopSends:1,unknownTaskWithheldHealth:true,incompleteInventoryWithheldHealth:true,accessDeniedStoppedSends:true,
   clockRegressionRejected:true,activeReservations:0,reservedMicroUsd:100,reservationIsBilledCost:false,scienceSuccess:false,
   preRegistryLegacyHealthOnly:true,preRegistryUnlistedActiveSessionDenied:true};
  await save('ticks',results);await save('ecs-calls',calls);await save('verification',proof);console.log(JSON.stringify({out,...proof}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
