import assert from 'node:assert/strict';
import test from 'node:test';
import {adaptiveWorkerGateway} from '../lib/adaptive-worker-gateway.js';
import {authFixture} from './fixtures/adaptive-auth.js';
import {hash} from './fixtures/adaptive-result.js';

const signal=new AbortController().signal;
async function setup(){
 const x=await authFixture(),d=x.f.d,p={CampaignId:d.campaign};d.planHash=hash(p);
 const state:any={SchemaVersion:'14B.adaptive-session.2',Cancelled:false,Campaign:{Boundary:{Plan:p,Pending:null,Stopped:false},Closures:[],
  Starts:[{Token:d.token,Fence:d.fence,TaskStopped:false,Outcome:0,PlanHash:d.planHash}]},Tasks:[{Token:d.token,Fence:d.fence,TaskId:x.f.expectation.taskId}]};
 const canonical=JSON.stringify(d),effect={canonical,digest:hash(d),createdAt:990};
 x.event.body=JSON.stringify({...JSON.parse(x.event.body),dispatchHash:hash(d)});
 const funding={funded:true,cancelled:false,launchEnabled:true,runtimeHash:hash(d.runtime),deadline:2000};
 const task:any={taskArn:x.f.expectation.taskId,clusterArn:d.runtime.cluster,taskDefinitionArn:d.runtime.taskDefinition,startedBy:d.token,
  lastStatus:'RUNNING',createdAt:new Date(990001),cpu:'1024',memory:'2048',launchType:'FARGATE',containers:[{name:'worker',imageDigest:d.runtime.imageDigest}],
  tags:Object.entries({AdaptiveCampaignId:d.campaign,AdaptiveAttemptId:d.token,AdaptivePlanHash:d.planHash,AdaptiveDispatchHash:hash(d),AdaptiveEpochId:d.epochId,AdaptiveConfigurationHash:d.configurationHash}).map(([key,value])=>({key,value}))};
 let claims=0,appends=0,guards=0;
 const ports={sessions:{inspect:async()=>({canonical:JSON.stringify(state)} as any),inspectEffect:async()=>effect,fundingStatus:async()=>funding},
  describe:async()=>task,inbox:{claim:async()=>{claims++;return '{}';},append:async()=>{appends++;return hash('accepted');},guard:async()=>{guards++;}}};
 const gateway=adaptiveWorkerGateway(x.config,ports,{maximumSamples:16,progressIntervalMilliseconds:1000},()=>1000001);
 return {...x,state,funding,task,ports,gateway,counts:()=>({claims,appends,guards}),run:()=>gateway(x.event,x.context,signal)};
}
test('gateway composes platform identity, session, funding and ECS before claim',async()=>{
 const x=await setup();await x.run();assert.deepEqual(x.counts(),{claims:1,appends:0,guards:0});
 x.event.body=JSON.stringify({...JSON.parse(x.event.body),operation:'guard'});await x.run();assert.equal(x.counts().guards,1);
});
for(const [label,change]of Object.entries<(x:any)=>void>({cancelled:x=>x.state.Cancelled=true,
 grantCancel:x=>x.funding.cancelled=true,unfunded:x=>x.funding.funded=false,notEnabled:x=>x.funding.launchEnabled=false,
 taskOwner:x=>x.state.Tasks[0].TaskId+='other',stopped:x=>x.state.Campaign.Starts[0].TaskStopped=true,
 failed:x=>x.state.Campaign.Starts[0].Outcome=2,fence:x=>x.state.Campaign.Starts[0].Fence++,
 image:x=>x.task.containers[0].imageDigest=hash('wrong'),notRunning:x=>x.task.lastStatus='PENDING',
 pending:x=>x.state.Campaign.Boundary.Pending={},closed:x=>x.state.Campaign.Closures=[{EpochId:x.f.d.epochId}],
 wrongIAM:x=>x.event.requestContext.authorizer.iam.userArn+='other'})){
 test('gateway rejects '+label+' before inbox mutation',async()=>{const x=await setup();change(x);await assert.rejects(x.run());assert.equal(x.counts().claims+x.counts().appends,0);});
}
test('pending epoch allows existing worker drain but never another bootstrap',async()=>{
 const x=await setup();x.state.Campaign.Boundary.Pending={};await assert.rejects(x.run());
 x.f.report.Progress.PlanHash=x.f.d.planHash;x.f.report.Progress.Telemetry.Final=false;
 x.event.body=JSON.stringify({...JSON.parse(x.event.body),operation:'progress',canonical:JSON.stringify(x.f.report)});
 await x.run();assert.equal(x.counts().appends,1);
});
test('AccessDenied is not transformed into a successful guard/claim',async()=>{
 const x=await setup();x.ports.describe=async()=>{throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};
 await assert.rejects(x.run(),/denied/);assert.equal(x.counts().claims,0);
});
test('readiness waits for ECS RUNNING and durable attach, without bootstrap writes',async()=>{
 const x=await setup();x.event.body=JSON.stringify({...JSON.parse(x.event.body),schemaVersion:'14B.adaptive-readiness-request.1',operation:'ready'});
 const binding=x.state.Tasks.pop();x.task.lastStatus='ACTIVATING';assert.equal((await x.run()).ready,false);
 x.task.lastStatus='RUNNING';assert.equal((await x.run()).ready,false);x.state.Tasks.push(binding);
 assert.equal((await x.run()).ready,true);assert.deepEqual(x.counts(),{claims:0,appends:0,guards:1});
});
test('readiness cannot hide cancellation, lost funding, stop or pending epoch',async()=>{
 for(const mutate of [(x:any)=>x.funding.cancelled=true,(x:any)=>x.funding.funded=false,(x:any)=>x.task.lastStatus='STOPPING',
  (x:any)=>x.state.Campaign.Boundary.Pending={}] ){
  const x=await setup();x.event.body=JSON.stringify({...JSON.parse(x.event.body),schemaVersion:'14B.adaptive-readiness-request.1',operation:'ready'});
  mutate(x);await assert.rejects(x.run());assert.equal(x.counts().claims+x.counts().appends,0);
 }
});

test('gateway accepts only a final progress sample with its exact task-scoped result version',async()=>{
 const x=await setup(),report=x.f.report,d=x.f.d,version='example-version';
 report.Progress.PlanHash=d.planHash;
 report.Progress.Telemetry.Final=true;
 const canonical=JSON.stringify(report),body={...JSON.parse(x.event.body),operation:'progress',canonical};
 const sha256=hash('result'),result={key:'adaptive/'+d.campaign+'/'+d.epochId+'/results/'+d.token+'/'+sha256.slice(7)+'.json',version,sha256,bytes:16};
 x.event.body=JSON.stringify(body);await assert.rejects(x.run(),/final progress requires/);assert.equal(x.counts().appends,0);
 x.event.body=JSON.stringify({...body,result:{...result,key:result.key.replace(d.token,'foreign')}});await assert.rejects(x.run(),/unbound adaptive result locator/);
 x.event.body=JSON.stringify({...body,result});await x.run();assert.equal(x.counts().appends,1);
 report.Progress.Telemetry.Final=false;
 x.event.body=JSON.stringify({...body,canonical:JSON.stringify(report),result});await assert.rejects(x.run(),/final progress requires/);
 assert.equal(x.counts().appends,1);
});
