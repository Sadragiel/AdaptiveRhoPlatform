import assert from 'node:assert/strict';
import test from 'node:test';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { EpochInputArtifacts } from '../lib/epoch-input-artifacts.js';
import { executeEpochAssignment } from '../lib/epoch-worker.js';
import { executionHandler } from '../lib/scientific-worker.js';
import { fixture, encode } from './epoch-result-fixture.js';

function setup() {
  const f = fixture(), ref = { key: 'test', versionId: 'v1', sha256: f.expected.inputSha256, bytes: encode(f.input).length };
  let claims = 0, executions = 0, verified = 0;
  const state = { failClaim: false, clock: 1000 };
  const request = { input: ref, image_digest: f.expected.imageDigest, code_revision: f.expected.codeRevision,
    worker_dll_sha256: f.expected.workerDllSha256, partition: 0, count: 1, vcpu: 1, memory_gib: 2, deadline: 1100 };
  const store = { async inspectionExpectation() { return f.expected; }, async inspectDispatch() { return { canonical: JSON.stringify(request) }; },
    async claimWorker() { claims++; if (state.failClaim) throw new Error('lost claim response'); },
    async assertWorkerCurrent() {}, async verify() { verified++; } } as unknown as EpochResultStore;
  const inputs = { async load() { return { ref, bytes: encode(f.input) }; } } as unknown as EpochInputArtifacts;
  const runtime = { dotnetPath: '/dotnet', workerDll: '/worker.dll', workerDllSha256: f.expected.workerDllSha256,
    codeRevision: f.expected.codeRevision, imageDigest: f.expected.imageDigest, workspaceRoot: '/tmp/test', timeoutSeconds: 30, endpoint: 'aws' };
  const factory: typeof executionHandler = r => {
    assert.equal(r.epoch?.launchToken, f.expected.launchToken); assert.equal(r.shared?.partitionIndex, 0);
    return async () => { executions++; return encode(f.result); };
  };
  const run = (signal = new AbortController().signal) => executeEpochAssignment(store, inputs, 'root', f.expected.launchToken,
    'synthetic-task', runtime, signal, () => state.clock, factory);
  return { state, request, runtime, run, counts: () => ({ claims, executions, verified }) };
}
test('worker derives scope, claims once then executes and verifies output', async () => {
  const f = setup(); await f.run(); assert.deepEqual(f.counts(), { claims: 1, executions: 1, verified: 1 });
});
test('runtime drift, expiry and abort refuse before claim or process', async () => {
  const f = setup(); f.runtime.codeRevision = 'b'.repeat(40); await assert.rejects(f.run());
  f.runtime.codeRevision = 'a'.repeat(40); f.state.clock = 1100; await assert.rejects(f.run());
  f.state.clock = 1000; await assert.rejects(f.run(AbortSignal.abort()));
  assert.deepEqual(f.counts(), { claims: 0, executions: 0, verified: 0 });
});
test('uncertain worker claim never starts process or retries', async () => {
  const f = setup(); f.state.failClaim = true; await assert.rejects(f.run(), /lost claim/);
  assert.deepEqual(f.counts(), { claims: 1, executions: 0, verified: 0 });
});
