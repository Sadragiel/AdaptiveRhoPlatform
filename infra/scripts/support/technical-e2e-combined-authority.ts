import assert from 'node:assert/strict';
import {isAbsolute,join,relative} from 'node:path';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';

/**
 * Gives one process invocation its own immutable deployment-authority files.
 * A later preflight/apply invocation receives a different directory and can
 * never overwrite or silently reuse an expired readiness observation.
 */
export function technicalE2eInvocationAuthorityPaths(runRoot:string,invocationId:string){
  assert(isAbsolute(runRoot),'combined run root must be absolute');
  assert.match(invocationId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const dir=join(runRoot,'deployment-authority',invocationId),rel=relative(runRoot,dir);
  assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel));
  return {dir,packet:join(dir,'packet.json'),approval:join(dir,'approval.json'),readiness:join(dir,'readiness.json')};
}

/**
 * Materializes each deployment-authority stage at most once per process
 * invocation. The promise itself is cached so concurrent callers share the
 * exact observation and a failed materialization cannot be retried silently.
 */
export function singleInvocationAuthorityMaterializer<TStage extends string,TValue>(
  materialize:(stage:TStage)=>Promise<TValue>,
){
  const cache=new Map<TStage,Promise<TValue>>();
  return (stage:TStage)=>{
    const existing=cache.get(stage);
    if(existing)return existing;
    const pending=materialize(stage);
    cache.set(stage,pending);
    return pending;
  };
}

export function technicalE2eExpectedStackHashes(
  stage:'initial'|'completed',initial:Record<string,string>,completion:unknown,
){
  assert.deepEqual(Object.keys(initial).sort(),['AdaptiveRhoPlatform-dev-ControlPlane','AdaptiveRhoPlatform-dev-ExecutionPlane']);
  for(const hash of Object.values(initial))assert.match(hash,/^sha256:[a-f0-9]{64}$/);
  if(stage==='initial')return structuredClone(initial);
  const value=structuredClone(completion) as any;
  assert(value&&typeof value==='object','durable group completion required');
  assert.match(value.groupHash,/^sha256:[a-f0-9]{64}$/);assert.match(value.receiptsHash,/^sha256:[a-f0-9]{64}$/);
  assert.match(value.readbackHash,/^sha256:[a-f0-9]{64}$/);assert.match(value.readinessHash,/^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(value.stackHashes??{}).sort(),Object.keys(initial).sort());
  for(const hash of Object.values(value.stackHashes))assert.match(hash as string,/^sha256:[a-f0-9]{64}$/);
  return structuredClone(value.stackHashes) as Record<string,string>;
}

export function technicalE2eCompletedFreshnessEvidence(
  priorPacketHash:string,groupCompletion:unknown,launchCompletion:unknown,capsuleReceipt:unknown,
){
  for(const value of [priorPacketHash])assert.match(value,/^sha256:[a-f0-9]{64}$/);
  const groupCompletionHash=releaseHash(groupCompletion),launchCompletionHash=releaseHash(launchCompletion),capsuleReceiptHash=releaseHash(capsuleReceipt);
  return {priorPacketHash,groupCompletionHash,launchCompletionHash,capsuleReceiptHash};
}
