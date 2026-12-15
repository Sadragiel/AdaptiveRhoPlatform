import type {Context} from 'aws-lambda';
import {parseScientificWorkV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {createScientificCompletionRuntimeV2,type CompletionRuntimeConfigV2} from './scientific-completion-runtime-v2.js';

export interface ObserverRequestV2 {body:string;stage:ScientificStageV2;executionArn:string;parentDeadline:number;campaignDeadline:number;}
/** Resolve MUST read trusted registration/workflow timing and funded grant,
 * not echo untrusted request fields. No deployed handler until resolver exists. */
export function makeScientificObserverV2(resolve:(r:ObserverRequestV2,signal:AbortSignal)=>Promise<CompletionRuntimeConfigV2>,
 createRuntime:typeof createScientificCompletionRuntimeV2=createScientificCompletionRuntimeV2){
 return async(event:any,context:Context)=>{
  const abort=new AbortController();let runtime:ReturnType<typeof createScientificCompletionRuntimeV2>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const exact=(v:any,k:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
   if(!exact(event,['request','attempt'])||!Number.isSafeInteger(event.attempt)||event.attempt<0||event.attempt>=64
    ||!exact(event.request,['body','stage','executionArn','parentDeadline','campaignDeadline']))throw Error('invalid observer event');
   const request=structuredClone(event.request) as ObserverRequestV2;
   const work=parseScientificWorkV2(request.body,request.stage);
   if(!Number.isSafeInteger(request.parentDeadline)||!Number.isSafeInteger(request.campaignDeadline)
    ||typeof request.executionArn!=='string')throw Error('invalid observer timing');
   if(!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-observer:[1-9][0-9]*$/.test(context.invokedFunctionArn))throw Error('unqualified observer');
   const remaining=context.getRemainingTimeInMillis();if(!Number.isSafeInteger(remaining)||remaining<5000)throw Error('observer time exhausted');
   timer=setTimeout(()=>abort.abort(),Math.min(29000,remaining-1000));
   const config=await resolve(request,abort.signal);abort.signal.throwIfAborted();
   if(config.campaignId!==work.experiment_id||config.configurationHash!==work.configuration_hash
    ||config.executionArn!==request.executionArn||config.parentDeadline!==request.parentDeadline||config.campaignDeadline!==request.campaignDeadline
    ||context.invokedFunctionArn.split(':')[4]!==config.account)throw Error('observer binding mismatch');
   runtime=createRuntime(config);const result=await runtime.handoff(request.body,request.stage,abort.signal);
   return {status:result.status}; // no token, worker output or raw error returned
  }catch{throw Error('scientific observation unconfirmed; reconcile before retry');}
  finally{if(timer)clearTimeout(timer);abort.abort();runtime?.close();}
 };
}
