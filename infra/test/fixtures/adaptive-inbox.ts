import {fixture,hash} from './adaptive-result.js';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {DynamoAdaptiveInboxReader} from '../../lib/adaptive-inbox-reader.js';
export async function inboxFixture(){
 const f=await fixture(),p={CampaignId:f.d.campaign,LogicalPartitions:2,DeadlineUnixSeconds:2000,
  Parameters:{EpochId:'initial',ExecutionProfileHash:f.d.executionProfileHash,ConfigurationHash:f.d.configurationHash,ExperimentId:f.d.experimentId}};
 f.d.planHash=hash(p);f.report.Progress.PlanHash=f.d.planHash;f.report.Progress.Telemetry.Final=false;
 const state:any={SchemaVersion:'14B.adaptive-session.2',Revision:2,Cancelled:false,LastObservedUnixSeconds:999,LastEstimatedCostUsd:0,Requests:[],
  Bounds:{BudgetStopFraction:0.95,BudgetScaleDownFraction:0.8},Campaign:{MaximumReservedMicroUsd:10000,Boundary:{Plan:p,Pending:null,Stopped:false},Closures:[],
   Starts:[{Token:f.d.token,Fence:1,TaskStopped:false,Outcome:0,PlanHash:f.d.planHash,Partition:0}]},Tasks:[{Token:f.d.token,Fence:1,TaskId:f.expectation.taskId}],
  Telemetry:{Policy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000},LastRoundUnixMilliseconds:0,LastSeen:[]}};
 const b={schemaVersion:'14B.adaptive-bootstrap.1',dispatch:JSON.stringify(f.d),session:JSON.stringify(state),taskId:f.expectation.taskId,maximumSamples:16,progressIntervalMilliseconds:1000};
 const rows=new Map<string,any>([['BOOTSTRAP',{version:'14B.adaptive-inbox.1',canonical:JSON.stringify(b),digest:hash(b),dispatch_hash:hash(f.d),
  task_id:b.taskId,deadline:2000,maximum_samples:16,interval_ms:1000,sequence:0,final:false}],
  ['SAMPLE#000',{version:'14B.adaptive-sample.1',canonical:JSON.stringify(f.report),digest:hash(f.report),received_at:1000000}]]);
 const calls:any[]=[];const db={config:{maxAttempts:async()=>1},send:async(c:any,options:any)=>{
  options.abortSignal.throwIfAborted();calls.push(c);if(c.constructor.name!=='GetCommand')throw Error('reader attempted a mutation');
  if(c.input.ConsistentRead!==true||c.input.Key.pk!==`ADAPTIVE_INBOX#${f.d.campaign}#${f.d.token}`)throw Error('unscoped read');
  return {Item:structuredClone(rows.get(c.input.Key.sk))};
 }}as unknown as DynamoDBDocumentClient;
 const reader=new DynamoAdaptiveInboxReader(db,'fixture',{maximumSamples:16,progressIntervalMilliseconds:1000});
 return {f,state,b,rows,calls,db,reader,read:()=>reader.latest(JSON.stringify(f.d),b.taskId,new AbortController().signal)};
}
