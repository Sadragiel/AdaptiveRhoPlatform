import assert from 'node:assert/strict';
import test from 'node:test';
import type {ECSClient,Task} from '@aws-sdk/client-ecs';
import {AdaptiveTaskLifecycle,parseAdaptiveDispatch,validateAdaptiveRuntime,type AdaptiveTaskRuntime} from '../lib/adaptive-task-lifecycle.js';
import type {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

const sha=(x:any)=>contentHash(Buffer.from(JSON.stringify(x))),h=(c:string)=>'sha256:'+c.repeat(64);
const token='00000000-0000-0000-0000-000000000001',signal=new AbortController().signal;
function fixture(){
 const account='0'.repeat(12),campaign='local-adaptive-lifecycle';let now=1000;
 const runtime:AdaptiveTaskRuntime={cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
  taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,
  imageDigest:h('a'),codeRevision:'b'.repeat(40),workerDllSha256:h('c'),taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
  executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
  bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30};
 const plan={CampaignId:campaign,Parameters:{EpochId:'epoch1',ExperimentId:'experiment1',ConfigurationHash:h('d'),ExecutionProfileHash:h('e')},LogicalPartitions:2,DeadlineUnixSeconds:2000};
 const state:any={SchemaVersion:'14B.adaptive-session.2',Revision:0,Cancelled:false,Campaign:{Boundary:{Plan:plan,Pending:null,Stopped:false},
  Starts:[{Token:token,Fence:1,PlanHash:sha(plan),EpochId:'epoch1',Partition:0,Outcome:0,TaskStopped:false}]},Tasks:[]};
 const effects=new Map<string,any>();let funded=true,cancelled=false,loseClaim=false;
 const snapshot=()=>({canonical:JSON.stringify(state),digest:sha(state),initialDigest:h('f'),summary:{id:campaign,revision:state.Revision,active:state.Campaign.Starts.filter((x:any)=>!x.TaskStopped).length,
  starts:1,maxStarts:10,maxWorkers:2,deadline:2000,budget:10000,perStart:100,reserve:100}});
 const sessions={inspect:async()=>snapshot(),fundingStatus:async()=>({funded,cancelled,deadline:2000,launchEnabled:true,runtimeHash:sha(runtime)}),
  inspectEffect:async(_c:string,kind:string,t:string)=>effects.get(kind+t)??null,
  claimEffect:async(_c:string,digest:string,kind:string,t:string,canonical:string)=>{
   assert.equal(digest,snapshot().digest);if(effects.has(kind+t))throw Error('conditional conflict');
   if(kind==='DISPATCH'&&(!funded||cancelled))throw Error('unfunded');
   const effect={canonical,digest:contentHash(Buffer.from(canonical)),createdAt:now};effects.set(kind+t,effect);
   if(loseClaim){loseClaim=false;throw Error('lost committed intent response');}return effect;
  },apply:async(_c:string,c:any)=>{
   assert.equal(c.ExpectedRevision,state.Revision);
   if(c.Operation==='attach')state.Tasks.push({Token:c.Token,Fence:c.Fence,TaskId:c.TaskId});
   else if(c.Operation==='cancel')state.Cancelled=true;
   else if(c.Operation==='stopped'){state.Campaign.Starts[0].TaskStopped=true;if(c.ExitCode!==0)state.Campaign.Starts[0].Outcome=2;}
   else throw Error('unexpected test command');state.Revision++;return {state:snapshot()};
  }} as unknown as AdaptiveSessionStore;
 const definition:any={taskDefinitionArn:runtime.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',taskRoleArn:runtime.taskRole,executionRoleArn:runtime.executionRole,
  runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},containerDefinitions:[{name:'worker',essential:true,image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${runtime.imageDigest}`}]};
 const arn=runtime.cluster.replace(':cluster/',':task/')+'/'+'a'.repeat(32);let task:Task|undefined,loseRun=false,loseStop=false;
 const calls:string[]=[],requests:any[]=[];
 const ecs={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{
  calls.push(c.constructor.name);requests.push(c.input);
  switch(c.constructor.name){
   case 'DescribeTaskDefinitionCommand':return {taskDefinition:definition};
   case 'RunTaskCommand':task={taskArn:arn,clusterArn:runtime.cluster,taskDefinitionArn:runtime.taskDefinition,startedBy:token,cpu:'1024',memory:'2048',launchType:'FARGATE',lastStatus:'RUNNING',createdAt:new Date(now*1000),
    tags:c.input.tags,containers:[{name:'worker',imageDigest:runtime.imageDigest,lastStatus:'RUNNING'}]};if(loseRun){loseRun=false;throw Error('lost RunTask response');}return {tasks:[task]};
   case 'DescribeTasksCommand':return task?{tasks:[task]}:{tasks:[],failures:[{reason:'MISSING'}]};
   case 'ListTasksCommand':return {taskArns:task?[arn]:[]};
   case 'StopTaskCommand':if(loseStop){loseStop=false;throw Error('lost stop response');}return {};
   default:throw Error('unexpected SDK command');
  }
 }} as unknown as ECSClient;
 const host=()=>new AdaptiveTaskLifecycle(ecs,sessions,runtime,()=>now);
 const input={key:`adaptive/${campaign}/epoch1/inputs/${'f'.repeat(64)}.json`,version:'immutable-version',sha256:h('f'),bytes:200};
 return {host,runtime,input,campaign,arn,state,effects,calls,requests,definition,ecs,sessions,snapshot,
  get task(){return task!;},set task(t:Task){task=t;},set now(n:number){now=n;},set cancelled(v:boolean){cancelled=v;},
  set loseClaim(v:boolean){loseClaim=v;},set loseRun(v:boolean){loseRun=v;},set loseStop(v:boolean){loseStop=v;}};
}

test('launch pins one immutable intent, sends once, and attaches only from full observed identity',async()=>{
 const f=fixture();assert.equal(await f.host().launch(f.campaign,token,f.input,signal),'ACTIVE');
 assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,1);assert.equal(f.state.Tasks[0].TaskId,f.arn);
 const d=parseAdaptiveDispatch(f.effects.get('DISPATCH'+token).canonical);assert.equal(d.deadline,1060);assert.equal(d.input.version,'immutable-version');
 await assert.rejects(f.host().launch(f.campaign,token,f.input,signal));assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,1);
 f.task={...f.task,lastStatus:'STOPPED',containers:[{...f.task.containers![0],lastStatus:'STOPPED',exitCode:0}]};
 assert.equal(await f.host().reconcile(f.campaign,token,f.arn,signal),'STOPPED');
 assert.equal(f.snapshot().summary.active,0);assert.equal(f.state.Campaign.Starts[0].Outcome,0); // exit0 is NOT mathematical success
 const revision=f.state.Revision;await f.host().reconcile(f.campaign,token,f.arn,signal);assert.equal(f.state.Revision,revision);
});
test('lost committed dispatch intent never permits a launch on replay',async()=>{
 const f=fixture();f.loseClaim=true;await assert.rejects(f.host().launch(f.campaign,token,f.input,signal));
 await assert.rejects(f.host().launch(f.campaign,token,f.input,signal));assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,0);
 await assert.rejects(f.host().discover(f.campaign,token,signal));assert.equal(f.snapshot().summary.active,1);
});
test('lost RunTask reply is recovered by discovery, never another dispatch',async()=>{
 const f=fixture();f.loseRun=true;await assert.rejects(f.host().launch(f.campaign,token,f.input,signal));assert.equal(f.state.Tasks.length,0);
 assert.equal(await f.host().discover(f.campaign,token,signal),'ACTIVE');assert.equal(f.state.Tasks.length,1);
 assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,1);assert.equal(f.snapshot().summary.active,1);
});
test('cancellation persists stop intent, does not release capacity, and needs actual STOPPED',async()=>{
 const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);f.cancelled=true;
 assert.equal(await f.host().reconcile(f.campaign,token,f.arn,signal),'STOP_REQUESTED');
 assert.equal(f.snapshot().summary.active,1);assert.equal(f.state.Cancelled,true);
 await f.host().reconcile(f.campaign,token,f.arn,signal);assert.equal(f.calls.filter(c=>c==='StopTaskCommand').length,1);
 f.task={...f.task,lastStatus:'STOPPED',containers:[{...f.task.containers![0],lastStatus:'STOPPED',exitCode:137}]};
 await f.host().reconcile(f.campaign,token,f.arn,signal);assert.equal(f.snapshot().summary.active,0);assert.equal(f.state.Campaign.Starts[0].Outcome,2);
});
test('lost stop response is uncertainty, bounded by grace, never claimed STOPPED',async()=>{
 const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);f.now=1060;f.loseStop=true;
 await assert.rejects(f.host().reconcile(f.campaign,token,f.arn,signal));assert.equal(f.snapshot().summary.active,1);
 f.now=1091;await assert.rejects(f.host().reconcile(f.campaign,token,f.arn,signal),/grace/);assert.equal(f.calls.filter(c=>c==='StopTaskCommand').length,1);
});
for(const failure of ['image','task-definition','tags','duplicate-tags','startedBy','exit','future','predates-intent','cpu','missing'] as const)
 test(`reconciliation refuses ${failure} without release or stop`,async()=>{
  const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);
  if(failure==='image')f.task.containers![0].imageDigest=h('b');
  if(failure==='task-definition')f.task.taskDefinitionArn=f.runtime.taskDefinition.replace(':1',':2');
  if(failure==='tags')f.task.tags=f.task.tags!.filter(t=>t.key!=='AdaptivePlanHash');
  if(failure==='duplicate-tags')f.task.tags!.push(f.task.tags![0]);
  if(failure==='startedBy')f.task.startedBy='foreign';
  if(failure==='exit')f.task.lastStatus='STOPPED';
  if(failure==='future')f.task.createdAt=new Date(1001000);
  if(failure==='predates-intent')f.task.createdAt=new Date(999000);
  if(failure==='cpu')f.task.cpu='2048';
  if(failure==='missing')f.task=undefined as unknown as Task;
  await assert.rejects(f.host().reconcile(f.campaign,token,f.arn,signal));assert.equal(f.snapshot().summary.active,1);
  assert.equal(f.calls.filter(c=>c==='StopTaskCommand').length,0);
 });
test('runtime and definition fail before any network effect intent',async()=>{
 const f=fixture();assert.throws(()=>validateAdaptiveRuntime({...f.runtime,taskSeconds:601}));
 f.definition.memory='4096';await assert.rejects(f.host().launch(f.campaign,token,f.input,signal));assert.equal(f.effects.size,0);
 assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,0);
});
test('parallel launch callers have one intent winner and at most one RunTask',async()=>{
 const f=fixture();await Promise.allSettled(Array.from({length:4},()=>f.host().launch(f.campaign,token,f.input,signal)));
 assert.equal(f.calls.filter(c=>c==='RunTaskCommand').length,1);assert.equal(f.state.Tasks.length,1);
});
test('failed-to-start STOPPED is explicit failure evidence, not an invented exit code',async()=>{
 const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);
 f.task={...f.task,lastStatus:'STOPPED',stopCode:'TaskFailedToStart',stoppedAt:new Date(1000000),containers:[]};
 await f.host().reconcile(f.campaign,token,f.arn,signal);assert.equal(f.state.Campaign.Starts[0].Outcome,2);
 assert.equal(f.snapshot().summary.active,0);
});
test('a failed-to-start label cannot hide a started container or missing stopped timestamp',async()=>{
 for(const started of [false,true]){
  const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);
  f.task={...f.task,lastStatus:'STOPPED',stopCode:'TaskFailedToStart',containers:[],
   ...(started?{startedAt:new Date(1000000),stoppedAt:new Date(1000000)}:{})};
  await assert.rejects(f.host().reconcile(f.campaign,token,f.arn,signal));assert.equal(f.snapshot().summary.active,1);
 }
});
test('invalid failed-to-start timestamps are rejected',async()=>{
 const f=fixture();await f.host().launch(f.campaign,token,f.input,signal);
 f.task={...f.task,lastStatus:'STOPPED',stopCode:'TaskFailedToStart',containers:[],stoppedAt:new Date(Number.NaN)};
 await assert.rejects(f.host().reconcile(f.campaign,token,f.arn,signal));assert.equal(f.snapshot().summary.active,1);
});
