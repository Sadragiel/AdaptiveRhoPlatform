import assert from 'node:assert/strict';
import { hasReadySigterm } from './ready-interruption-guard.js';
export interface LogRequest { logGroupName:string; logStreamName:string; startTime:number; endTime:number;
  limit:number; startFromHead:boolean; nextToken?:string }
export interface LogPage { events?:{timestamp?:number;message?:string}[]; nextForwardToken?:string }
/** Caller owns authentication/transport. Read-only, bounded to 4 pages/1000 events.
 * Missing/truncated evidence is inconclusive, never evidence of recovery.
 */
export async function readReadySigterm(read:(request:LogRequest)=>Promise<LogPage>, taskArn:string,
  readyAt:number, windowEnd:number, requestedAt:number, acknowledgedAt:number) {
  const stream=`worker/worker/${taskArn.split('/').at(-1)}`;
  // Validate ARN and timing before calling any external service.
  hasReadySigterm([],stream,taskArn,readyAt,windowEnd,requestedAt,acknowledgedAt);
  assert.ok([readyAt,windowEnd,requestedAt,acknowledgedAt].every(Number.isSafeInteger));
  assert.ok(readyAt>=0 && readyAt<=requestedAt && requestedAt<=acknowledgedAt && acknowledgedAt<windowEnd
    && windowEnd-readyAt<=120);
  let token:string|undefined;
  for(let page=0;page<4;page++) {
    const response=await read({logGroupName:'/adaptive-rho/dev/workers',logStreamName:stream,
      startTime:requestedAt*1000,endTime:windowEnd*1000,limit:250,startFromHead:true,...(token?{nextToken:token}:{})});
    assert.ok(Array.isArray(response.events) && response.events.length<=250);
    if(hasReadySigterm(response.events,stream,taskArn,readyAt,windowEnd,requestedAt,acknowledgedAt))return 'sigterm-observed';
    if(!response.nextForwardToken || response.nextForwardToken===token)return 'inconclusive';
    assert.equal(typeof response.nextForwardToken,'string');token=response.nextForwardToken;
  }
  return 'inconclusive';
}
