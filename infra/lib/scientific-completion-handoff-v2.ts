import {observeScientificCompletionV2} from './scientific-completion-observer-v2.js';
import {encodeFinalizerRequestV2} from './scientific-finalizer-request-v2.js';
import {parseScientificWorkV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {checkScientificCampaignTimingV2} from './scientific-smoke-timing-v2.js';

/** Trusted short-lived observation boundary, not a polling loop or worker API.
 * Deadlines and execution identity MUST come from the controller, not message.
 * start must be the durable single-use companion starter. Never log payload.
 * Deployment/trigger/cost authorization is deliberately separate. */
export async function handoffScientificCompletionV2(
 host:{campaignId:string;configurationHash:string;executionArn:string;parentDeadline:number;campaignDeadline:number},
 body:string,stage:ScientificStageV2,
 store:Parameters<typeof observeScientificCompletionV2>[0],
 ports:Parameters<typeof observeScientificCompletionV2>[4] & {
  pilotExecutionManifest?:Parameters<typeof observeScientificCompletionV2>[4]['manifest'];
  start(payload:Uint8Array,signal:AbortSignal):Promise<{executionArn:string;inputHash:string}>;
 },
 signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)){
 const h={...host},w=parseScientificWorkV2(body,stage);
 if(w.experiment_id!==h.campaignId||w.configuration_hash!==h.configurationHash
  ||!/^arn:aws:states:us-east-1:[0-9]{12}:execution:[A-Za-z0-9_-]{1,80}:[A-Za-z0-9_-]{1,80}$/.test(h.executionArn))throw Error('completion handoff identity mismatch');
 const check=()=>{signal.throwIfAborted();const now=clock();
  if(!Number.isSafeInteger(now)||now<0||![h.parentDeadline,h.campaignDeadline].every(Number.isSafeInteger)
   ||Math.min(h.parentDeadline,h.campaignDeadline)-now<240)throw Error('insufficient completion handoff window');
  return now;};
 check();const registered=await store.inspect(h.campaignId);
 // Validate registered envelope, never a shorter worker-supplied timing claim.
 checkScientificCampaignTimingV2(registered.registration.envelope,h.campaignId,h.configurationHash);
 const needsReceipt=stage==='execution'&&registered.registration.envelope.pilotTiming?.version==='14B.pilot-timing.3';
 const manifest=needsReceipt?ports.pilotExecutionManifest:ports.manifest;
 if(!manifest)throw Error('pilot execution manifest receipt reader required');
 check();const observed=await observeScientificCompletionV2(store,body,stage,h.executionArn,{...ports,manifest},signal,clock);
 if(observed.status==='PENDING')return {status:'PENDING' as const};
 // 210-second companion ceiling plus30seconds parent transition margin. This is
 // a configured bound, not an AWS scheduling-latency guarantee.
 const now=check();const payload=encodeFinalizerRequestV2({schema_version:'2.0.0',stage,mode:'initial',body,
  proposed:observed.artifact,executionArn:h.executionArn,validatorDeadline:now+90,deadline:now+120});
 const started=await ports.start(payload,signal);
 return {status:'STARTED' as const,...started};
}
