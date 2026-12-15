import type {Task} from '@aws-sdk/client-ecs';
import {contentHash} from './cloud-worker-contract.js';
import {parseScientificBundle} from './scientific-worker.js';
import {parseAdaptiveDispatch,validateAdaptiveTask,validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';
import {inspectAdaptiveCampaignReport,type AdaptiveAcceptanceStore,type AdaptiveResultLocator} from './adaptive-result-collector.js';
import {verifyAdaptiveResult} from './adaptive-result.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveEquationVerifier} from './adaptive-equation-process.js';
import {cacheAdaptiveUpstreamVersions,inspectAdaptiveScientificSource,type AdaptiveScientificSourceOptions} from './adaptive-scientific-lineage.js';
import type {ScientificInputPortsV2} from './scientific-stage-inputs-v2.js';

const digest=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const hash=(v:unknown):v is string=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==keys.sort().join('|'))throw Error('invalid adaptive finalization scope');};
export interface AdaptiveScientificFinalizationScope {
 campaign:string;initialSessionHash:string;lineageHash:string;runtimeInventoryHash:string;validatorSourceHash:string;
 runtime:AdaptiveTaskRuntime;executionEnvironment:'local-simulation'|'aws';
}
export interface AdaptiveScientificFinalizationPorts {
 parent:ScientificInputPortsV2;sessions:Pick<AdaptiveSessionStore,'inspect'|'inspectEffect'>;receipts:AdaptiveAcceptanceStore;
 equation:AdaptiveEquationVerifier;
 read(locator:AdaptiveResultLocator,signal:AbortSignal):Promise<Uint8Array>;
 observe(dispatch:string,taskId:string,signal:AbortSignal):Promise<Task>;
}
const verified=new WeakSet<object>();
/** Read-only semantic finalization. No workflow callback, publication, grant or
 * stage acceptance write. Caller must fence returned parent/session digests in
 * its eventual transaction. All observations/readers are trusted host ports. */
export async function inspectAdaptiveScientificExecution(body:string,options:AdaptiveScientificSourceOptions,scope:AdaptiveScientificFinalizationScope,
 ports:AdaptiveScientificFinalizationPorts,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
 scope=structuredClone(scope);exact(scope,['campaign','initialSessionHash','lineageHash','runtimeInventoryHash','validatorSourceHash','runtime','executionEnvironment']);
 validateAdaptiveRuntime(scope.runtime);
 if(typeof scope.campaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(scope.campaign)||/[\r\n]/.test(scope.campaign)||
  [scope.initialSessionHash,scope.lineageHash,scope.runtimeInventoryHash,scope.validatorSourceHash].some(h=>!hash(h))||
  !['local-simulation','aws'].includes(scope.executionEnvironment)||ports.equation.sourceHash!==scope.validatorSourceHash)throw Error('unbound adaptive finalization');
 // Recheck the parent and accepted references on both passes. The exact
 // immutable upstream bytes can be shared within this invocation.
 const parent=cacheAdaptiveUpstreamVersions(ports.parent,signal);
 signal.throwIfAborted();const lineage=await inspectAdaptiveScientificSource(body,options,parent,signal,clock);
 if(lineage.lineageHash!==scope.lineageHash||lineage.lineage.codeRevision!==scope.runtime.codeRevision)throw Error('adaptive finalizer source binding changed');
 const snapshot=await ports.sessions.inspect(scope.campaign,signal);
 if(snapshot.initialDigest!==scope.initialSessionHash)throw Error('adaptive finalizer session origin changed');
 const report=await inspectAdaptiveCampaignReport(ports.sessions,ports.receipts,scope.campaign,signal);
 if(report.sessionHash!==snapshot.digest||report.status!=='completed')throw Error('adaptive execution is not a completed terminal campaign');
 const source=parseScientificBundle(lineage.source,{taskClass:'execution',experimentId:lineage.lineage.sourceExperimentId,configurationHash:lineage.lineage.walkConfigurationHash},scope.runtime.codeRevision);
 const attestations:any[]=[];let total=0;
 const read=async(locator:AdaptiveResultLocator)=>{signal.throwIfAborted();total+=locator.bytes;
  if(!Number.isSafeInteger(locator.bytes)||locator.bytes<1||locator.bytes>5*1048576||total>32*1048576)throw Error('adaptive finalization file budget exceeded');
  const bytes=Buffer.from(await ports.read(locator,signal));signal.throwIfAborted();
  if(bytes.length!==locator.bytes||contentHash(bytes)!==locator.sha256)throw Error('adaptive finalization object changed');return bytes;};
 for(const attempt of report.attempts){
  const effect=await ports.sessions.inspectEffect(scope.campaign,'DISPATCH',attempt.token,signal);
  if(!effect||contentHash(Buffer.from(effect.canonical))!==effect.digest)throw Error('adaptive finalization dispatch absent/corrupt');
  const d=parseAdaptiveDispatch(effect.canonical);
  if(d.campaign!==scope.campaign||d.token!==attempt.token||d.planHash!==attempt.planHash||d.fence!==attempt.fence||d.partition!==attempt.partition||d.epochId!==attempt.epochId||
   d.configurationHash!==lineage.lineage.walkConfigurationHash||JSON.stringify(d.runtime)!==JSON.stringify(scope.runtime)||d.deadline>lineage.lineage.deadline)
   throw Error('adaptive attempt outside scientific lineage');
  const observation=validateAdaptiveTask(d,await ports.observe(effect.canonical,attempt.taskId,signal),clock());signal.throwIfAborted();
  if(observation.taskArn!==attempt.taskId||observation.lastStatus!=='STOPPED')throw Error('adaptive finalization requires confirmed STOPPED');
  const input=await read(d.input),parsed=parseScientificBundle(input,{taskClass:'execution',experimentId:d.experimentId,configurationHash:d.configurationHash},d.runtime.codeRevision);
  if(!parsed.contextBytes.equals(source.contextBytes)||!parsed.policyBytes.equals(source.policyBytes)||parsed.bundle.settings.walk_count!==source.bundle.settings.walk_count||
   parsed.bundle.settings.max_segment_steps!==source.bundle.settings.max_segment_steps)throw Error('adaptive epoch substituted frozen scientific inputs');
  if(attempt.outcome==='failed'){attestations.push({token:attempt.token,dispatchHash:effect.digest,taskId:attempt.taskId,outcome:'failed',equation:null});continue;}
  const a=attempt.acceptance!;
  if(observation.containers?.[0]?.exitCode!==0||a.dispatchHash!==effect.digest||a.validatorSourceHash!==scope.validatorSourceHash||
   a.runtimeInventoryHash!==scope.runtimeInventoryHash||JSON.stringify(a.input)!==JSON.stringify(d.input)||a.configurationHash!==d.configurationHash||
   a.executionProfileHash!==d.executionProfileHash||a.experimentId!==d.experimentId)throw Error('adaptive acceptance outside frozen runtime');
  const output=await read(a.result),integrity=verifyAdaptiveResult(input,output,{dispatch:effect.canonical,taskId:attempt.taskId,assignmentHash:a.assignmentHash,
   runtimeInventoryHash:a.runtimeInventoryHash,finalObservationHash:a.finalObservationHash,resultHash:a.result.sha256});
  const math=await ports.equation.verify(input,output,signal);signal.throwIfAborted();
  if(JSON.stringify(math)!==JSON.stringify(a.equation)||math.contextId!==lineage.lineage.contextId||math.datasetSplit!=='test'||
   math.equationVerified!==integrity.reportedVerified||math.discreteLog!==integrity.discreteLog)throw Error('adaptive finalizer equation/held-out mismatch');
  attestations.push({token:attempt.token,dispatchHash:effect.digest,taskId:attempt.taskId,outcome:'completed',equation:math});
 }
 // Re-read accepted upstream refs/parent and actual C# state. Terminal snapshots
 // are not immutable merely because a caller supplied a prior receipt.
 const fresh=await inspectAdaptiveScientificSource(body,options,parent,signal,clock),after=await ports.sessions.inspect(scope.campaign,signal);
 if(fresh.lineageHash!==scope.lineageHash||after.digest!==snapshot.digest||after.initialDigest!==scope.initialSessionHash)throw Error('adaptive finalization snapshot changed');
 const scalarSet=new Set(attestations.filter(a=>a.equation?.equationVerified).map(a=>a.equation.discreteLog));
 if(scalarSet.size>1)throw Error('adaptive attempts disagree on discrete log');
 const result={schemaVersion:'14B.adaptive-scientific-execution.1',executionEnvironment:scope.executionEnvironment,lineage:lineage.lineage,lineageHash:scope.lineageHash,
  adaptiveCampaign:scope.campaign,initialSessionHash:scope.initialSessionHash,runtimeHash:digest(scope.runtime),runtimeInventoryHash:scope.runtimeInventoryHash,
  validatorSourceHash:scope.validatorSourceHash,report,attestations,equationVerified:scalarSet.size===1,discreteLog:scalarSet.size===1?[...scalarSet][0]:null,
  billingVerified:false,metricsIndependentlyVerified:false};
 const bytes=Buffer.from(JSON.stringify(result));if(bytes.length>1048576)throw Error('adaptive execution aggregate too large');
 const receipt=Object.freeze({canonical:bytes.toString(),sha256:contentHash(bytes),parentDigest:lineage.lineage.campaignDigest,sessionDigest:snapshot.digest});
 verified.add(receipt);return receipt;
}

/** Only an in-process verified execution can produce a reduction. Parsed worker
 * JSON is not a substitute. Failed attempts/aborted epochs are never omitted. */
export function reduceAdaptiveScientificExecution(receipt:Awaited<ReturnType<typeof inspectAdaptiveScientificExecution>>) {
 if(!verified.has(receipt)||contentHash(Buffer.from(receipt.canonical))!==receipt.sha256)throw Error('trusted adaptive execution receipt required');
 const e=JSON.parse(receipt.canonical),r=e.report;
 const reduction={schemaVersion:'14B.adaptive-scientific-reduction.1',campaign:e.lineage.campaign,campaignConfigurationHash:e.lineage.campaignConfigurationHash,
  adaptiveCampaign:e.adaptiveCampaign,executionHash:receipt.sha256,lineageHash:e.lineageHash,modelHash:e.lineage.modelHash,contextId:e.lineage.contextId,datasetSplit:'test',
  policy:e.lineage.policy,walkConfigurationHash:e.lineage.walkConfigurationHash,executionEnvironment:e.executionEnvironment,
  attempts:r.attempts.length,completedAttempts:r.attempts.filter((a:any)=>a.outcome==='completed').length,failedAttempts:r.attempts.filter((a:any)=>a.outcome==='failed').length,
  epochs:r.epochs.length,abortedEpochs:r.epochs.filter((x:any)=>!x.completed).length,logicalPartitions:r.logicalPartitions,activeReservations:r.activeReservations,
  reservedMicroUsd:r.reservedMicroUsd,reservationIsBilledCost:false,billingUsd:null,billingVerified:false,equationVerified:e.equationVerified,discreteLog:e.discreteLog,
  comparativeSpeedup:null,metricsIndependentlyVerified:false};
 return {canonical:JSON.stringify(reduction),sha256:digest(reduction)};
}
