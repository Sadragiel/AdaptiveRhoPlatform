import assert from 'node:assert/strict';
import { readyForInterruption, ReadyRecord } from '../../lib/interruption-readiness.js';
import type { InterruptScope, InterruptSnapshot } from './interruption-guard.js';
export const readySpecHash='sha256:08979252c4675abc8c6585a8262dc5fefe3d12a5ace6cf0308c0e02ac0a8f3b9';
export interface ReadySnapshot extends InterruptSnapshot {
  ready?: ReadyRecord; leaseOwner: string; leaseFence: number; leaseStatus: string;
}
export interface ReadyIntent { experimentId:string; taskArn:string; observedAt:number; specSha256:string; leaseOwner:string; windowEnd:number }
export interface ReadyPorts { inspect():Promise<ReadySnapshot>; claim(intent:ReadyIntent):Promise<boolean>; stop(taskArn:string):Promise<void> }
export function validateReadyScope(s:InterruptScope) {
  assert.equal(s.experimentId,'step14b-interrupt-ready-20260911');
  assert.equal(s.configurationHash,'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b');
  assert.equal(s.imageDigest,'sha256:67909c689d9a0b8e0329c51ea9495602925bb1da94aa27bd1dc0c1b5f8d02e0f');
  assert.match(s.envelopeHash,/^[a-f0-9]{64}$/);
  assert.match(s.clusterArn,/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/);
  const prefix=s.clusterArn.replace(':cluster/adaptive-rho-dev-execution',':task-definition/adaptive-rho-dev-worker:');
  assert.ok(s.taskDefinitionArn.startsWith(prefix));
  // Exact deployed revision must be provided by the reviewed driver, not guessed.
  const revision=s.taskDefinitionArn.slice(prefix.length);assert.match(revision,/^[1-9][0-9]*$/);assert.ok(Number.isSafeInteger(Number(revision)));
}
export function readyTarget(s:InterruptScope,r:ReadySnapshot,now:number):string|undefined {
  validateReadyScope(s);
  assert.ok(Number.isSafeInteger(now)&&Number.isSafeInteger(r.observedAt)&&now>=r.observedAt&&now-r.observedAt<=5);
  assert.equal(r.maxStarts,3);assert.equal(r.maxConcurrent,2);
  for(const b of [r.cancelled,r.partitionComplete,r.slotStopped])assert.equal(typeof b,'boolean');
  assert.ok(Number.isSafeInteger(r.totalStarts)&&r.totalStarts>=0&&r.totalStarts<=3&&Number.isSafeInteger(r.deadline));
  if(r.workflowStatus!=='RUNNING'||r.cancelled||r.partitionComplete||r.totalStarts!==2||r.taskStatus!=='RUNNING'
    ||r.desiredStatus!=='RUNNING'||r.slotStopped||r.deadline-now<420)return undefined;
  assert.equal(r.partition,0);assert.equal(r.clusterArn,s.clusterArn);assert.equal(r.taskDefinitionArn,s.taskDefinitionArn);
  assert.equal(r.imageDigest,s.imageDigest);assert.equal(r.slotEnvelopeHash,s.envelopeHash);assert.equal(r.slotTaskArn,r.taskArn);
  const prefix=s.clusterArn.replace(':cluster/',':task/')+'/';
  assert.ok(r.taskArn.startsWith(prefix)&&/^[a-f0-9]{32}$/.test(r.taskArn.slice(prefix.length)));
  assert.match(r.launchToken,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);assert.equal(r.startedBy,r.launchToken);
  assert.match(r.leaseOwner,/^[a-f0-9-]{36}$/);
  assert.ok(Array.isArray(r.tags));const tags=new Map<string,string>();
  for(const t of r.tags){assert.ok(t.key&&t.value!==undefined&&!tags.has(t.key));tags.set(t.key,t.value);}
  for(const [key,value] of Object.entries({ExperimentId:s.experimentId,ConfigurationHash:s.configurationHash,EnvelopeHash:s.envelopeHash,LaunchToken:r.launchToken}))assert.equal(tags.get(key),value);
  if(!readyForInterruption(r.ready,{owner:r.leaseOwner,fence:r.leaseFence,status:r.leaseStatus,lease_expires:r.leaseExpires},now,readySpecHash))return undefined;
  return r.taskArn;
}
export async function interruptReadyOnce(scope:InterruptScope,ports:ReadyPorts,clock:()=>number){
  const first=await ports.inspect(),target=readyTarget(scope,first,clock());if(!target)return 'inconclusive';
  if(!await ports.claim({experimentId:scope.experimentId,taskArn:target,observedAt:first.observedAt,specSha256:readySpecHash,
    leaseOwner:first.leaseOwner,windowEnd:first.ready!.window_end}))return 'already-claimed';
  const fresh=await ports.inspect();
  if(readyTarget(scope,fresh,clock())!==target||fresh.leaseOwner!==first.leaseOwner||fresh.ready!.window_end!==first.ready!.window_end)return 'inconclusive';
  await ports.stop(target);return 'stop-requested';
}
/** Exact task log stream and bounded provider timestamp, not generic abort text.
 * Positive evidence only; still requires intent acknowledgement, lifecycle and artifacts.
 */
export function hasReadySigterm(events:{timestamp?:number;message?:string}[], actualStream:string,taskArn:string,
  readyAt:number,windowEnd:number,stopRequestedAt:number,acknowledgedAt:number):boolean {
  assert.match(taskArn,/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/);
  if(actualStream!==`worker/worker/${taskArn.split('/').at(-1)}`)return false;
  if(![readyAt,windowEnd,stopRequestedAt,acknowledgedAt].every(Number.isSafeInteger)
    ||readyAt>stopRequestedAt||stopRequestedAt>acknowledgedAt||acknowledgedAt>=windowEnd)return false;
  return events.some(e=>{
    if(!Number.isSafeInteger(e.timestamp)||e.timestamp!<stopRequestedAt*1000||e.timestamp!>=windowEnd*1000||!e.message||e.message.length>1024)return false;
    try{const m=JSON.parse(e.message);return m.event==='interruption_sigterm_received'&&m.spec_sha256===readySpecHash;}catch{return false;}
  });
}
