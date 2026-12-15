/** Offline real C# reducer + real TS cost function. No AWS SDK or task launch.
 * Replays the same synthetic slowdown with fixture vs operating prices. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {adaptiveControllerCost} from '../lib/adaptive-controller-scope.js';
import {adaptiveOperatingEstimate} from '../lib/adaptive-operating-estimate.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {controllerFixture} from '../test/fixtures/adaptive-controller.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
async function main(){
 assert.equal(process.argv.length,2);
 const root=resolve(__dirname,'../..'),dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),pins:Record<string,string>={};
 const configRaw=await readFile(join(root,'configs/adaptive-operating-budget-review-20260917.json'));
 const c=JSON.parse(configRaw.toString()),priced=adaptiveOperatingEstimate(c),signal=new AbortController().signal;
 for(const n of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));
 const processor=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 const createRaw=await readFile(join(root,'artifacts/step14b/adaptive-controller-local-1789649388477/create.json'));
 async function replay(label:string,cost:{fixedMicroUsd:number;perTickMicroUsd:number;perStartMicroUsd:number;maximumMicroUsd:number},optIn=false){
  const {scope}=await controllerFixture(),create=JSON.parse(createRaw.toString());
  scope.campaign='local-budget-'+label;scope.maximumStarts=8;scope.maximumTicks=8;scope.maximumSamples=8;
  scope.cost={evidenceHash:contentHash(configRaw),...cost};create.Plan.CampaignId=scope.campaign;
  if(optIn)create.Bounds.ReservedOverheadPolicy={SchemaVersion:'14B.reserved-overhead-policy.1',FixedReservedMicroUsd:cost.fixedMicroUsd,
   MaximumMicroUsd:cost.maximumMicroUsd,EvidenceHash:scope.cost.evidenceHash};
  create.MaximumReservedMicroUsd=cost.maximumMicroUsd;create.PerStartReserveMicroUsd=cost.perStartMicroUsd;
  let state=JSON.parse(await processor(JSON.stringify(create),signal)).State;scope.initialSessionHash=hash(state);
  const initial=structuredClone(state);
  const apply=async(operation:string,now:number,extra:Record<string,unknown>)=>{
   const p=state.Campaign.Boundary.Plan,command={RequestId:label+'-'+state.Revision,ExpectedRevision:state.Revision,Operation:operation,
    ExpectedPlanHash:hash(p),NowUnixSeconds:now,...extra};
   const result=JSON.parse(await processor(JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:state,Command:command}),signal));
   state=result.State;return result;
  };
  const token='local-budget-worker',task='synthetic-task';
  await apply('reserve',1000,{Token:token,Partition:0});
  await apply('attach',1000,{Token:token,Fence:1,TaskId:task});
  const decisions:any[]=[];
  for(const [sequence,steps]of [800,1600,2400,2480].entries()){
   const p=state.Campaign.Boundary.Plan,now=1001+sequence;
   const estimate=adaptiveControllerCost(scope,JSON.stringify(state),scope.initialSessionHash,sequence+1);
   const report={TaskId:task,GeneratedAtUnixMilliseconds:now*1000,Progress:{PlanHash:hash(p),Token:token,Fence:1,Partition:0,LogicalPartitions:2,
    Telemetry:{Sequence:sequence,ExperimentId:p.Parameters.ExperimentId,ConfigurationHash:p.Parameters.ConfigurationHash,ElapsedSeconds:sequence+1,
     Steps:steps,SubmittedPoints:steps/8,QueueDepth:0,QueueCapacity:100,LeaseRetries:0,Failures:0,InformativeCollisions:0,
     UninformativeCollisions:0,MemoryBytes:1000,StoreSubmissions:sequence+1,StoreLatencyMilliseconds:(sequence+1)*10,Final:false}}};
   const result=await apply('observe',now,{ExecutionProfileHash:p.Parameters.ExecutionProfileHash,
    Observation:{SchemaVersion:'14B.telemetry-round.1',ObservedAtUnixMilliseconds:now*1000,EstimatedCostUsd:estimate/1e6,Reports:[report]}});
   decisions.push({sequence,estimateMicroUsd:estimate,ratio:estimate/cost.maximumMicroUsd,decision:result.Decision});
   if(state.Campaign.Boundary.Pending!==null||state.Campaign.Boundary.Stopped)break;
  }
  return {label,initial,cost,decisions,pending:state.Campaign.Boundary.Pending,
   desiredWorkerCount:state.Campaign.Boundary.Pending?.Target.Parameters.WorkerCount??state.Campaign.Boundary.Plan.Parameters.WorkerCount};
 }
 const fixture=await replay('fixture',{fixedMicroUsd:100,perTickMicroUsd:10,perStartMicroUsd:100,maximumMicroUsd:10000});
 const operating=await replay('operating',priced.cost);
 const repaired=await replay('repaired',priced.cost,true);
 assert.equal(fixture.desiredWorkerCount,2);assert.equal(operating.desiredWorkerCount,1);
 assert(operating.decisions.some(d=>d.decision.ReasonCode==='budget_scale_down'));
 assert.equal(repaired.desiredWorkerCount,2);assert(repaired.decisions.some(d=>d.decision.ReasonCode==='sudden_slowdown'));
 assert.equal(repaired.decisions[0].estimateMicroUsd,operating.decisions[0].estimateMicroUsd);
 const sourcePins:Record<string,string>={};
 for(const name of ['infra/lib/adaptive-controller-scope.ts','infra/lib/adaptive-operating-estimate.ts',
  'src/AdaptiveRho.Parallel/AdaptiveController.cs','src/AdaptiveRho.Parallel/AdaptiveCampaignSession.cs','src/AdaptiveRho.Parallel/AdaptiveTelemetryAggregation.cs',
  'infra/lib/adaptive-scientific-preparation.ts',
  'infra/scripts/review-adaptive-cost-behavior-local.ts'])sourcePins[name]=contentHash(await readFile(join(root,name)));
 const report={schemaVersion:'14B.adaptive-cost-behavior-review.2',at:new Date().toISOString(),
  status:'PASS_LOCAL_OPT_IN_COST_POLICY_REPAIR',awsAccountCalls:0,awsWrites:0,sourcePins,runtimePins:pins,
  operatingConfigHash:contentHash(configRaw),sameSlowdownInputs:true,syntheticTelemetry:true,scientificSuccess:false,
  fixedFraction:priced.cost.fixedMicroUsd/priced.cost.maximumMicroUsd,defaultScaleDownFraction:0.8,
  fixture,operating,repaired,legacyOperatingPolicyStillRejected:true,fullEstimateUnchanged:true,arithmeticFitIsNotBehavioralAcceptance:true,
  minimumFullLifetimeProgressIntervalMilliseconds:Math.ceil(60000/(8-2)),
  localFourSampleTimingIsNotFargateEvidence:true,financialPass:false,launchAuthorized:false};
 const out=join(root,'artifacts/step14b/adaptive-cost-behavior-'+randomUUID());await mkdir(out);
 await writeFile(join(out,'review.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({directory:relative(root,out),status:report.status,fixedFraction:report.fixedFraction,
  fixtureDesiredWorkers:fixture.desiredWorkerCount,operatingDesiredWorkers:operating.desiredWorkerCount,
  repairedDesiredWorkers:repaired.desiredWorkerCount,operatingDecisions:operating.decisions,awsWrites:0}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
