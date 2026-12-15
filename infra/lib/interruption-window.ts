import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { validateIdentity, WorkIdentity } from './cloud-worker-contract.js';
import type { WorkerPorts } from './cloud-worker-runner.js';

export interface InterruptionWindowSpec {
  version: 'interruption-window-v1';
  work: WorkIdentity;
  partition: 0 | 1;
  holdMilliseconds: number;
}

/** Explicit trusted smoke composition, not enabled in cloud-worker-main.
 * No AWS clients/writes, no mutation of leases or admission, no scientific output.
 * Timeout is failure, never permission to run the original partition computation.
 */
export function createInterruptionWindow(spec: InterruptionWindowSpec): NonNullable<WorkerPorts['beforeExecute']> {
  assert.equal(spec.version, 'interruption-window-v1');
  validateIdentity(spec.work);
  assert.equal(spec.work.taskClass, 'execution');
  assert.match(spec.work.experimentId, /^step14b-interrupt-[a-z0-9-]{1,50}$/);
  assert.ok(spec.partition === 0 || spec.partition === 1);
  assert.ok(Number.isSafeInteger(spec.holdMilliseconds) && spec.holdMilliseconds >= 1 && spec.holdMilliseconds <= 120000);
  // Copy immutable scope: caller mutation must not retarget an installed hook.
  const work = { ...spec.work }, partition = spec.partition, hold = spec.holdMilliseconds;
  return async (actual, lease, signal) => {
    validateIdentity(actual);
    assert.equal(actual.experimentId, work.experimentId);
    assert.equal(actual.configurationHash, work.configurationHash);
    assert.equal(actual.taskClass, work.taskClass);
    assert.match(lease.owner, /^[a-f0-9-]{36}$/);
    assert.ok(Number.isSafeInteger(lease.fence) && lease.fence >= 1 && lease.fence <= 3);
    signal.throwIfAborted();
    if (partition !== 0 || lease.fence !== 1) return;
    await delay(hold, undefined, { signal });
    throw new Error('Interruption window elapsed without cancellation; not recovery evidence');
  };
}
