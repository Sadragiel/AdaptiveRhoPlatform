import test from 'node:test';
import assert from 'node:assert/strict';
import { runScientificPythonStageV2 } from '../lib/scientific-python-stage-v2.js';

test('composed Python stage rejects cancellation and invalid envelope before external ports', async () => {
  let calls = 0;
  const store: any = { inspectDispatch: async () => { calls++; throw new Error('unexpected'); } };
  const objects = { read: async () => { calls++; return Buffer.alloc(0); }, putIfAbsent: async () => { calls++; return 'v1'; } };
  for (const signal of [AbortSignal.abort(), new AbortController().signal])
    await assert.rejects(runScientificPythonStageV2(store, '{}', 'selection', 'attempt', {} as any, {} as any, objects, signal));
  assert.equal(calls, 0);
});
