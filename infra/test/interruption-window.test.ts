import assert from 'node:assert/strict';
import test from 'node:test';
import { createInterruptionWindow, InterruptionWindowSpec } from '../lib/interruption-window.js';
const spec: InterruptionWindowSpec = { version: 'interruption-window-v1', partition: 0, holdMilliseconds: 5,
  work: { experimentId: 'step14b-interrupt-local-window', configurationHash: `sha256:${'a'.repeat(64)}`, taskClass: 'execution' } };
const lease = { owner: '11111111-1111-4111-8111-111111111111', fence: 1 };
test('window rejects invalid bounds and non-smoke identities', () => {
  for (const hold of [0, -1, 120001, NaN, 1.5]) assert.throws(() => createInterruptionWindow({ ...spec, holdMilliseconds: hold }));
  assert.throws(() => createInterruptionWindow({ ...spec, work: { ...spec.work, experimentId: 'production' } }));
  assert.throws(() => createInterruptionWindow({ ...spec, partition: 2 as 0 }));
});
test('window timeout fails closed; never releases initial computation', async () => {
  await assert.rejects(createInterruptionWindow(spec)(spec.work, lease, new AbortController().signal), /window elapsed/);
});
test('second partition and replacement fences bypass hold', async () => {
  for (const [partition, fence] of [[1,1], [0,2], [0,3]] as const)
    await createInterruptionWindow({ ...spec, partition })(spec.work, { ...lease, fence }, new AbortController().signal);
});
test('cancellation stops a long hold and pre-aborted replacement cannot run', async () => {
  const a = new AbortController();
  const pending = createInterruptionWindow({ ...spec, holdMilliseconds: 120000 })(spec.work, lease, a.signal);
  a.abort(); await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(createInterruptionWindow(spec)(spec.work, { ...lease, fence: 2 }, a.signal));
});
test('scope is copied, mismatched work and invalid fence fail closed', async () => {
  const s = { ...spec, work: { ...spec.work } }, gate = createInterruptionWindow(s);
  s.work.experimentId = 'step14b-interrupt-other';
  await assert.rejects(gate(s.work, lease, new AbortController().signal));
  await assert.rejects(gate(spec.work, { ...lease, fence: 0 }, new AbortController().signal));
  await gate(spec.work, { ...lease, fence: 2 }, new AbortController().signal);
});
