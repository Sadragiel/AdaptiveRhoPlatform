import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import {runAdaptiveScientificWorker,type AdaptiveWorkerRuntime} from './adaptive-scientific-worker.js';
import {verifyAdaptiveResult} from './adaptive-result.js';
import {AdaptiveWorkerHttp,type AdaptiveWorkerAddress,adaptiveTaskCredentials,adaptiveBounded} from './adaptive-worker-http.js';
import {AdaptiveWorkerArtifacts,adaptiveWorkerS3} from './adaptive-worker-artifacts.js';
import {setTimeout as delay} from 'node:timers/promises';
import {adaptiveReadyProbes} from './adaptive-worker-limits.js';

/** Retry only an explicit read-only NOT_READY result. No exception, bootstrap,
 * POST ambiguity, access denial or computation is retried. Cost bound: 8 probes. */
export async function awaitAdaptiveWorkerReady(channel:Pick<AdaptiveWorkerHttp,'ready'>,signal:AbortSignal) {
  await adaptiveBounded(signal,30000,async bounded=>{
    for(let probe=0;probe<adaptiveReadyProbes;probe++){
      if(await channel.ready(bounded))return;
      if(probe+1<adaptiveReadyProbes)await delay(1000,undefined,{signal:bounded});
    }
    throw Error('adaptive readiness exhausted before bootstrap');
  });
}

/** One complete worker lifecycle, without controller privileges. Ports are
 * injected for offline composition; production factory below admits ECS only. */
export async function runAdaptiveTransportWorker(runtime:AdaptiveWorkerRuntime,
  channel:Pick<AdaptiveWorkerHttp,'ready'|'bootstrap'|'guard'|'publish'>,
  artifacts:(dispatch:string)=>Pick<AdaptiveWorkerArtifacts,'input'|'result'>,signal:AbortSignal) {
  await awaitAdaptiveWorkerReady(channel,signal);
  const b=await channel.bootstrap(signal),d=parseAdaptiveDispatch(b.dispatch);
  const milliseconds=Math.min(d.runtime.taskSeconds*1000,d.deadline*1000-Date.now());
  if(milliseconds<1)throw Error('adaptive task deadline expired before input');
  return adaptiveBounded(signal,milliseconds,async bounded=>{
    await channel.guard(bounded);const objects=artifacts(b.dispatch),input=await objects.input(bounded);let final:string|undefined;
    const worker=await runAdaptiveScientificWorker(runtime,{...b,input}, {
      guard:s=>channel.guard(s),publish:async(canonical,s)=>{
        if(JSON.parse(canonical).Progress.Telemetry.Final){final=canonical;return;}
        await channel.publish(canonical,s);
      }},bounded);
    if(!final)throw Error('adaptive final receipt absent');
    const expected={dispatch:b.dispatch,taskId:b.taskId,assignmentHash:worker.assignmentHash,
      runtimeInventoryHash:contentHash(Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(runtime.pins).sort().map(n=>[n,runtime.pins[n]]))))),
      finalObservationHash:contentHash(Buffer.from(final)),resultHash:contentHash(worker.result)};
    // Local provenance only; the independent math collector still runs after STOPPED.
    verifyAdaptiveResult(input,worker.result,expected);await channel.guard(bounded);
    const result=await objects.result(worker.result,bounded);
    await channel.publish(final,bounded,result);
    return {result,expectation:expected,workspace:worker.workspace};
  });
}

/** Cloud-capable factory, not deployed or invoked by ordinary module import. */
export async function runAdaptiveAwsWorker(runtime:AdaptiveWorkerRuntime,address:AdaptiveWorkerAddress,signal:AbortSignal) {
  if(runtime.endpoint!=='aws')throw Error('cloud adaptive worker requires AWS DP transport');
  const credentials=adaptiveTaskCredentials(),channel=new AdaptiveWorkerHttp(address,credentials),s3=adaptiveWorkerS3(credentials);
  try{return await runAdaptiveTransportWorker(runtime,channel,d=>new AdaptiveWorkerArtifacts(s3,d),signal);}
  finally{s3.destroy();}
}
