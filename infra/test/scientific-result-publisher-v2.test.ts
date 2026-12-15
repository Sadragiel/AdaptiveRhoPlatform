import test from 'node:test';
import assert from 'node:assert/strict';
import { publishScientificResultV2, ScientificPublicationPortsV2 } from '../lib/scientific-result-publisher-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const image = 'sha256:' + 'a'.repeat(64);
const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: 'publish-test',
  configuration_hash: image, dependencies: [], task_token: 'do-not-publish' });
function fixture() {
  const stored = new Map<string, Buffer>(); let writes = 0;
  const ports: ScientificPublicationPortsV2 = { guard: async () => {},
    putIfAbsent: async (key, bytes) => { writes++; if (stored.has(key)) throw new Error('already present'); stored.set(key, Buffer.from(bytes)); return 'v1'; },
    read: async (key, version) => { assert.equal(version, 'v1'); return stored.get(key)!; } };
  const run = (files = [{ path: 'manifest.json', bytes: Buffer.from('{}') }], signal = new AbortController().signal) =>
    publishScientificResultV2(body, 'generation', image, files, ports, signal);
  return { stored, ports, run, writes: () => writes };
}
test('publication writes manifest last, verifies versions, deduplicates hashes and omits callback token', async () => {
  const f = fixture(); const bytes = Buffer.from('{}');
  const ref = await f.run([{ path: 'manifest.json', bytes }, { path: 'same.json', bytes }]);
  assert.equal(f.writes(), 2); assert.equal(contentHash(f.stored.get(ref.key)!), ref.sha256);
  assert.equal(JSON.stringify([...f.stored.values()].map(b => b.toString())).includes('do-not-publish'), false);
  await assert.rejects(f.run(), /already present/);
});
test('all schema errors reject before first write', async () => {
  for (const path of ['../manifest.json', 'CON.json', 'Manifest.json', 'x.']) {
    const f = fixture(); await assert.rejects(f.run([{ path, bytes: Buffer.from('{}') }])); assert.equal(f.writes(), 0);
  }
});
test('uncertain committed write is never retried or followed by manifest', async () => {
  const f = fixture(), put = f.ports.putIfAbsent;
  f.ports.putIfAbsent = async (...args) => { await put(...args); throw new Error('lost response'); };
  await assert.rejects(f.run(), /lost response/); assert.equal(f.writes(), 1); assert.equal(f.stored.size, 1);
});
test('missing version or readback corruption cannot publish a completion manifest', async () => {
  for (const missing of [true, false]) {
    const f = fixture(), put = f.ports.putIfAbsent;
    if (missing) f.ports.putIfAbsent = async (...args) => { await put(...args); return 'null'; };
    else f.ports.read = async () => Buffer.from('corrupt');
    await assert.rejects(f.run()); assert.equal(f.writes(), 1);
  }
});
test('campaign guard and abort stop further writes, leaving partial data', async () => {
  for (const abort of [true, false]) {
    const f = fixture(), controller = new AbortController(); let calls = 0;
    f.ports.guard = async () => { if (++calls === 2) { if (abort) controller.abort(); else throw new Error('cancelled campaign'); } };
    await assert.rejects(f.run(undefined, controller.signal)); assert.equal(f.writes(), 1);
  }
});
