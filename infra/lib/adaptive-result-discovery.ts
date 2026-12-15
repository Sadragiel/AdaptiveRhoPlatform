import type {S3Client} from '@aws-sdk/client-s3';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import {AdaptiveVersionedObjects,adaptiveExactReadFailureKind} from './adaptive-versioned-objects.js';
import {adaptiveInboxExpectation,type AdaptiveInboxReader} from './adaptive-inbox-reader.js';
import {collectAdaptiveResult,type AdaptiveAcceptanceStore} from './adaptive-result-collector.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveEquationVerifier} from './adaptive-equation-process.js';

type CollectionFailureCode='CONTROLLER_COLLECT_INBOX'|'CONTROLLER_COLLECT_READ_AUTH'|'CONTROLLER_COLLECT_READ_METADATA'|
 'CONTROLLER_COLLECT_READ_TRANSPORT'|'CONTROLLER_COLLECT_READ_OTHER'|'CONTROLLER_COLLECT_ACCEPTANCE';
export class AdaptiveCollectionError extends Error {
 constructor(readonly code:CollectionFailureCode){super('adaptive result collection failed');this.name='AdaptiveCollectionError';}
}

/** The stopped owner and authenticated final sample bind one exact result.
 * Both reads share a bounded, idempotent transport and precede acceptance. */
export async function collectAdaptiveInboxResult(ports:{sessions:Pick<AdaptiveSessionStore,'inspect'|'inspectEffect'|'apply'>;
  inbox:AdaptiveInboxReader;receipts:AdaptiveAcceptanceStore;equation:AdaptiveEquationVerifier;s3:S3Client},
  campaign:string,token:string,runtimeInventoryHash:string,signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
  let phase:'INBOX'|'READ'|'ACCEPTANCE'='INBOX';
  try{
    const snapshot=await ports.sessions.inspect(campaign,signal),s=JSON.parse(snapshot.canonical),
      t=s.Campaign.Starts.find((v:any)=>v.Token===token),task=s.Tasks.find((v:any)=>v.Token===token);
    if(!t||!task||!t.TaskStopped||t.Outcome===2)throw Error('adaptive collection requires a stopped nonfailed owner');
    const effect=await ports.sessions.inspectEffect(campaign,'DISPATCH',token,signal);
    if(!effect)throw Error('adaptive collection dispatch missing');
    const d=parseAdaptiveDispatch(effect.canonical);
    if(d.campaign!==campaign||d.token!==token||d.fence!==t.Fence||d.planHash!==t.PlanHash)throw Error('adaptive collection dispatch mismatch');
    const inbox=await ports.inbox.latest(effect.canonical,task.TaskId,signal);
    if(!inbox?.sample?.final||!inbox.sample.result)throw Error('stopped adaptive worker lacks a final version-pinned result');
    const locator=inbox.sample.result,expected=adaptiveInboxExpectation(inbox,runtimeInventoryHash,locator.sha256);
    phase='READ';
    const prefix='adaptive/'+campaign+'/'+d.epochId+'/';
    const objects=new AdaptiveVersionedObjects(ports.s3,d.runtime.cluster.split(':')[4],d.runtime.bucket,
      [prefix+'inputs/',prefix+'results/'+token+'/'],{calls:4,bytes:34*1048576,objectBytes:12*1048576,writes:0,readAttempts:2,retryDelayMilliseconds:100});
    const output=await objects.read(locator.key,locator.version,signal),input=await objects.read(d.input.key,d.input.version,signal);
    phase='ACCEPTANCE';
    return await collectAdaptiveResult(ports.sessions,ports.receipts,ports.equation,input,output,expected,locator,signal,clock);
  }catch(error){
    if(phase!=='READ')throw new AdaptiveCollectionError(phase==='INBOX'?'CONTROLLER_COLLECT_INBOX':'CONTROLLER_COLLECT_ACCEPTANCE');
    const kind=adaptiveExactReadFailureKind(error);
    const code={AUTH:'CONTROLLER_COLLECT_READ_AUTH',METADATA:'CONTROLLER_COLLECT_READ_METADATA',
      TRANSIENT:'CONTROLLER_COLLECT_READ_TRANSPORT',OTHER:'CONTROLLER_COLLECT_READ_OTHER'} as const;
    throw new AdaptiveCollectionError(code[kind]);
  }
}
