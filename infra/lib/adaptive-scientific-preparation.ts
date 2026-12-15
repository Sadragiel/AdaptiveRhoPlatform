import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveProcessor} from './adaptive-controller-process.js';
import type {ScientificInputPortsV2} from './scientific-stage-inputs-v2.js';
import {inspectAdaptiveScientificSource,type AdaptiveScientificSourceOptions} from './adaptive-scientific-lineage.js';
import {parseAdaptiveControllerScope,adaptiveControllerCost,validateReservedOverheadPolicy,type AdaptiveControllerScope} from './adaptive-controller-scope.js';
import {adaptiveControllerWorkflow} from './adaptive-controller-workflow.js';
import {parseAdaptiveGatewayScope} from './adaptive-gateway-host.js';
import {parseAdaptiveWatchdogScope,type AdaptiveWatchdogScope} from './adaptive-watchdog-host.js';
import {validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';

const exact=(v:any,fields:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==fields.sort().join('|'))throw Error('invalid adaptive preparation fields');};
const hash=(v:unknown)=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const encode=(v:unknown)=>JSON.stringify(v),digest=(v:unknown)=>contentHash(Buffer.from(encode(v)));
const integer=(n:unknown,lo:number,hi:number)=>Number.isSafeInteger(n)&&(n as number)>=lo&&(n as number)<=hi;
export interface AdaptiveScientificPreparation {
 campaign:string;deadline:number;runtime:AdaptiveTaskRuntime;runtimeInventoryHash:string;validatorSourceHash:string;
 controller:{functionVersion:string;executionName:string};gateway:{roleId:string;functionVersion:string;urlDomain:string};
 watchdog:{functionVersion:string;existingCampaigns:AdaptiveWatchdogScope['campaigns']};
 maximumTicks:number;maximumSamples:number;progressIntervalMilliseconds:number;cost:AdaptiveControllerScope['cost'];
 scheduler:Parameters<typeof adaptiveControllerWorkflow>[2];
 initial:{logicalPartitions:number;maximumWorkers:number;maximumStarts:number;workerCount:number;batchSize:number;taskAllocation:number;restartLimit:number;
  bounds:Record<string,unknown>;telemetryPolicy:Record<string,unknown>};
}
/** Offline/read-only preparation, NOT a grant writer or approval. Uses the real
 * pinned C# create+inspect reducer. No funding flag, DynamoDB row or AWS mutation
 * is emitted. A later admission transaction must fence the parent digest and
 * independently debit the approved account/campaign envelope before create. */
export async function prepareAdaptiveScientificCampaign(body:string,sourceOptions:AdaptiveScientificSourceOptions,spec:AdaptiveScientificPreparation,
 parent:ScientificInputPortsV2,processor:AdaptiveProcessor,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 signal.throwIfAborted();spec=structuredClone(spec);sourceOptions=structuredClone(sourceOptions);
 exact(spec,['campaign','deadline','runtime','runtimeInventoryHash','validatorSourceHash','controller','gateway','watchdog','maximumTicks','maximumSamples','progressIntervalMilliseconds','cost','scheduler','initial']);
 exact(spec.controller,['functionVersion','executionName']);exact(spec.gateway,['roleId','functionVersion','urlDomain']);exact(spec.watchdog,['functionVersion','existingCampaigns']);
 exact(spec.initial,['logicalPartitions','maximumWorkers','maximumStarts','workerCount','batchSize','taskAllocation','restartLimit','bounds','telemetryPolicy']);
 const now=clock(),i=spec.initial,runtime=validateAdaptiveRuntime(spec.runtime);
 validateReservedOverheadPolicy(i.bounds?.ReservedOverheadPolicy,spec.cost);
 if(!integer(now,0,Number.MAX_SAFE_INTEGER)||!integer(spec.deadline,now+1,now+3600)||
  typeof spec.campaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(spec.campaign)||/[\r\n]/.test(spec.campaign)||
  !hash(spec.runtimeInventoryHash)||!hash(spec.validatorSourceHash)||!integer(i.logicalPartitions,1,2)||!integer(i.maximumWorkers,1,i.logicalPartitions)||
  !integer(i.maximumStarts,i.logicalPartitions,16)||!integer(i.workerCount,1,i.maximumWorkers)||!integer(i.batchSize,1,1024)||
  !integer(i.taskAllocation,1,8)||!integer(i.restartLimit,1,32)||i.bounds?.MaximumWorkers!==i.maximumWorkers||
  typeof spec.controller.executionName!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(spec.controller.executionName)||/[\r\n]/.test(spec.controller.executionName)||
  !Array.isArray(spec.watchdog.existingCampaigns)||spec.watchdog.existingCampaigns.length>3||
  spec.watchdog.existingCampaigns.some(c=>c.campaign===spec.campaign))throw Error('unbounded adaptive preparation');
 if(!integer(spec.maximumSamples,2,128)||!integer(spec.progressIntervalMilliseconds,100,60000)||
  2+Math.ceil(runtime.taskSeconds*1000/spec.progressIntervalMilliseconds)>spec.maximumSamples)
  throw Error('telemetry cap cannot cover maximum task lifetime');
 const source=await inspectAdaptiveScientificSource(body,sourceOptions,parent,signal,clock);
 if(spec.deadline>source.lineage.deadline||runtime.codeRevision!==source.lineage.codeRevision||spec.campaign===source.lineage.campaign)
  throw Error('adaptive preparation outside parent lineage');
 const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:spec.campaign,
  Parameters:{DistinguishedBits:sourceOptions.settings.distinguished_bits,BatchSize:i.batchSize,WorkerCount:i.workerCount,TaskAllocation:i.taskAllocation,RestartLimit:i.restartLimit,
   ConfigurationHash:source.lineage.walkConfigurationHash,EpochId:'initial',ExperimentId:source.lineage.sourceExperimentId},
  LogicalPartitions:i.logicalPartitions,MaximumConcurrentWorkers:i.maximumWorkers,MaximumTotalStarts:i.maximumStarts,DeadlineUnixSeconds:spec.deadline},Bounds:i.bounds,
  MaximumReservedMicroUsd:spec.cost.maximumMicroUsd,PerStartReserveMicroUsd:spec.cost.perStartMicroUsd,
  ValidatedConfigurationHashes:[source.lineage.walkConfigurationHash],TelemetryPolicy:i.telemetryPolicy};
 const created=JSON.parse(await processor(encode(request),signal));signal.throwIfAborted();
 const state=created.State,initialCanonical=encode(state),initialSessionHash=contentHash(Buffer.from(initialCanonical));
 if((state?.Bounds?.ReservedOverheadPolicy!=null)!==(i.bounds?.ReservedOverheadPolicy!=null)||
  Object.entries(i.bounds?.ReservedOverheadPolicy??{}).some(([key,value])=>state?.Bounds?.ReservedOverheadPolicy?.[key]!==value))
  throw Error('controller changed frozen reserved-overhead policy');
 if(created.Replayed!==false||created.NewReservation!==null||state?.SchemaVersion!=='14B.adaptive-session.2'||state.Revision!==0||state.Cancelled||
  state.Campaign?.Starts?.length!==0||state.Campaign?.Closures?.length!==0||state.Requests?.length!==0||state.Tasks?.length!==0||state.Results?.length!==0||
  encode(state.ValidatedConfigurationHashes)!==encode(request.ValidatedConfigurationHashes))throw Error('preparation did not receive fresh actual controller state');
 for(const [key,value]of Object.entries(request.Plan)){
  if(key==='Parameters'){for(const [name,p]of Object.entries(value))if(state.Campaign.Boundary.Plan.Parameters[name]!==p)throw Error('controller changed prepared parameters');}
  else if(state.Campaign.Boundary.Plan[key]!==value)throw Error('controller changed prepared plan');
 }
 const inspected=JSON.parse(await processor(encode({SchemaVersion:'14B.adaptive-request.1',Action:'inspect',State:state}),signal));signal.throwIfAborted();
 if(encode(inspected.State)!==initialCanonical)throw Error('controller initial round-trip changed');
 const account=runtime.cluster.split(':')[4],lambda=(name:string,version:string)=>`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${name}:${version}`,
  executionArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-adaptive-controller:${spec.controller.executionName}`;
 // Hash the independent intent first. Derived scopes refer to it; the intent
 // never includes its own hash or a derived scope hash (no circular commitment).
 const intent={schemaVersion:'14B.adaptive-admission-intent.1',campaign:spec.campaign,parentCampaign:source.lineage.campaign,
  parentConfigurationHash:source.lineage.campaignConfigurationHash,parentDigest:source.lineage.campaignDigest,parentRevision:source.lineage.campaignRevision,
  lineageHash:source.lineageHash,initialSessionHash,createRequestHash:digest(request),sourceHash:source.sourceHash,specification:spec,
  funded:false,launchAuthorized:false,requiresFreshFinancialApproval:true},intentHash=digest(intent);
 const controller:AdaptiveControllerScope={schemaVersion:'14B.adaptive-controller-scope.1',campaign:spec.campaign,grantHash:intentHash,initialSessionHash,runtime,
  runtimeInventoryHash:spec.runtimeInventoryHash,sourceBundleHash:source.sourceHash,sourceExperimentId:source.lineage.sourceExperimentId,configurationHash:source.lineage.walkConfigurationHash,
  functionArn:lambda('controller',spec.controller.functionVersion),functionVersion:spec.controller.functionVersion,executionArn,maximumSamples:spec.maximumSamples,
  progressIntervalMilliseconds:spec.progressIntervalMilliseconds,deadline:spec.deadline,maximumTicks:spec.maximumTicks,maximumStarts:i.maximumStarts,maximumWorkers:i.maximumWorkers,cost:spec.cost};
 const controllerHash=digest(controller);parseAdaptiveControllerScope(Buffer.from(encode(controller)),controllerHash);
 adaptiveControllerCost(controller,initialCanonical,initialSessionHash,0);
 const gateway={schemaVersion:'14B.adaptive-gateway-scope.1',campaign:spec.campaign,grantHash:intentHash,maximumSamples:spec.maximumSamples,
  progressIntervalMilliseconds:spec.progressIntervalMilliseconds,identity:{runtime,...spec.gateway,functionAliasArn:lambda('gateway','worker-ingress')}},gatewayHash=digest(gateway);
 parseAdaptiveGatewayScope(Buffer.from(encode(gateway)),gatewayHash);
 const watchdog:AdaptiveWatchdogScope={schemaVersion:'14B.adaptive-watchdog-scope.1',cluster:runtime.cluster,functionArn:lambda('watchdog',spec.watchdog.functionVersion),
  functionVersion:spec.watchdog.functionVersion,campaigns:[...spec.watchdog.existingCampaigns,{campaign:spec.campaign,grantHash:intentHash,initialSessionHash,runtime}]},watchdogHash=digest(watchdog);
 parseAdaptiveWatchdogScope(Buffer.from(encode(watchdog)),watchdogHash);
 const workflow=adaptiveControllerWorkflow(controller,controllerHash,spec.scheduler),maximumScheduleSeconds=
  spec.maximumTicks*spec.scheduler.taskTimeoutSeconds+(spec.maximumTicks-1)*spec.scheduler.intervalSeconds;
 const fresh=await inspectAdaptiveScientificSource(body,sourceOptions,parent,signal,clock);signal.throwIfAborted();const finished=clock();
 if(fresh.lineageHash!==source.lineageHash||!integer(finished,now,spec.deadline-1)||
  maximumScheduleSeconds>spec.scheduler.workflowTimeoutSeconds||spec.scheduler.workflowTimeoutSeconds>spec.deadline-finished||
  runtime.taskSeconds+runtime.stopGraceSeconds>spec.deadline-finished)throw Error('prepared source changed or lifetime envelope insufficient');
 const artifacts={'lineage.json':encode(source.lineage),'source.json':source.source.toString(),'create-request.json':encode(request),'initial-session.json':initialCanonical,
  'admission-intent.json':encode(intent),'controller-scope.json':encode(controller),'gateway-scope.json':encode(gateway),'watchdog-scope.json':encode(watchdog),
  'controller-workflow.json':encode(workflow.definition),
  'finalization-scope.json':encode({campaign:spec.campaign,initialSessionHash,lineageHash:source.lineageHash,runtimeInventoryHash:spec.runtimeInventoryHash,
   validatorSourceHash:spec.validatorSourceHash,runtime,executionEnvironment:'aws'})};
 const inventory=Object.fromEntries(Object.entries(artifacts).map(([name,canonical])=>[name,{sha256:contentHash(Buffer.from(canonical)),bytes:Buffer.byteLength(canonical)}]));
 return Object.freeze({artifacts:Object.freeze(artifacts),manifest:encode({schemaVersion:'14B.adaptive-preparation.1',campaign:spec.campaign,parentCampaign:source.lineage.campaign,
  parentDigest:source.lineage.campaignDigest,initialSessionHash,intentHash,controllerHash,gatewayHash,watchdogHash,inventory,
  funded:false,launchAuthorized:false,requiresFreshFinancialApproval:true,maximumScheduleSeconds})});
}
