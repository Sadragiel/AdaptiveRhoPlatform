import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveInput,AdaptiveTaskDispatch} from './adaptive-task-lifecycle.js';

/** Freeze the task-scoped locator before it enters the durable inbox. Only
 * the independently validated, exact object version can be collected. */
export function bindAdaptiveResultLocator(dispatch:AdaptiveTaskDispatch,value:unknown):AdaptiveInput {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join('|')!=='bytes|key|sha256|version')
  throw Error('invalid adaptive result locator');
 const {key,version,sha256,bytes}=value as AdaptiveInput;
 const prefix='adaptive/'+dispatch.campaign+'/'+dispatch.epochId+'/results/'+dispatch.token+'/';
 if(typeof sha256!=='string'||!/^sha256:[0-9a-f]{64}$/.test(sha256)||key!==prefix+sha256.slice(7)+'.json'||
   typeof version!=='string'||!version||version==='null'||version.length>1024||/[\x00-\x1f\x7f]/.test(version)||
   !Number.isSafeInteger(bytes)||bytes<1||bytes>5*1048576)
  throw Error('unbound adaptive result locator');
 return {key,version,sha256,bytes};
}

export function adaptiveProgressAcknowledgement(canonical:string,result?:AdaptiveInput):string {
 return contentHash(Buffer.from(result?JSON.stringify({canonical,result}):canonical));
}
