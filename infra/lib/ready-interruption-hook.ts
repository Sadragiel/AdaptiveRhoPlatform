import assert from 'node:assert/strict';
import { contentHash, WorkIdentity, validateIdentity } from './cloud-worker-contract.js';
import { parseScientificBundle } from './scientific-worker.js';
import { createInterruptionWindow } from './interruption-window.js';
import { InterruptionReadiness } from './interruption-readiness.js';
import type { WorkerPorts } from './cloud-worker-runner.js';
export interface ReadyTestSpec {
  version: 'ready-interruption-v1'; work: WorkIdentity; inputSha256: string;
  codeRevision: string; holdSeconds: 120;
}
export function parseReadyTestSpec(value: unknown): ReadyTestSpec {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  const s = value as ReadyTestSpec;
  assert.deepEqual(Object.keys(s).sort(), ['codeRevision','holdSeconds','inputSha256','version','work'].sort());
  assert.equal(s.version,'ready-interruption-v1');assert.equal(s.holdSeconds,120);
  validateIdentity(s.work); assert.deepEqual(Object.keys(s.work).sort(),['experimentId','taskClass','configurationHash'].sort());
  assert.equal(s.work.taskClass,'execution'); assert.match(s.work.experimentId,/^step14b-interrupt-[a-z0-9-]{1,50}$/);
  assert.match(s.inputSha256,/^sha256:[a-f0-9]{64}$/);assert.match(s.codeRevision,/^[a-f0-9]{40}$/);
  return JSON.parse(JSON.stringify(s));
}
export function readyTestSpecHash(spec: ReadyTestSpec): string {
  const s=parseReadyTestSpec(spec);
  return contentHash(Buffer.from(JSON.stringify([s.version,s.work.experimentId,s.work.configurationHash,s.work.taskClass,s.inputSha256,s.codeRevision,s.holdSeconds])));
}
export function readyInterruptionHook(value: unknown, partition: 0|1,
  readiness: Pick<InterruptionReadiness,'publish'>, deadline: number,
  clock=()=>Math.floor(Date.now()/1000), emit=(event: Record<string,unknown>)=>console.log(JSON.stringify(event))): NonNullable<WorkerPorts['beforeExecute']> {
  const spec=parseReadyTestSpec(value), hash=readyTestSpecHash(spec);
  assert.ok(partition===0 || partition===1);assert.ok(Number.isSafeInteger(deadline));
  return async(work,lease,signal,input)=>{
    assert.deepEqual({experimentId:work.experimentId,taskClass:work.taskClass,configurationHash:work.configurationHash},spec.work);
    assert.ok(input);assert.equal(contentHash(input),spec.inputSha256);
    parseScientificBundle(input,work,spec.codeRevision);signal.throwIfAborted();
    assert.ok(Number.isSafeInteger(lease.fence) && lease.fence>=1 && lease.fence<=3);
    if(partition!==0 || lease.fence!==1)return;
    const start=clock(), end=start+120;
    assert.ok(deadline>=end+30,'insufficient worker deadline for test window');
    await readiness.publish({work:spec.work,specSha256:hash},lease,start,end);
    signal.throwIfAborted();
    const remaining=end-clock();assert.ok(remaining>=15 && remaining<=120,'readiness publication exceeded safe window');
    emit({event:'interruption_window_ready',spec_sha256:hash,fence:lease.fence,window_end:end});
    try {
      await createInterruptionWindow({version:'interruption-window-v1',work:spec.work,partition,holdMilliseconds:remaining*1000})(work,lease,signal);
    } catch(error) {
      emit({event:'interruption_window_exit',spec_sha256:hash,cancelled:signal.aborted});throw error;
    }
  };
}
