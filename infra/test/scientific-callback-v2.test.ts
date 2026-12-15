import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendScientificCallbackV2 } from '../lib/scientific-callback-v2.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { scientificCallbackAwsV2 } from '../lib/scientific-callback-aws-v2.js';
const id = 'callback-test', hash = `sha256:${'a'.repeat(64)}`;
const body = JSON.stringify({ schema_version: '2.0.0', experiment_id: id,
  configuration_hash: hash, task_class: 'generation', dependencies: [], task_token: 'synthetic-secret' });
const artifact = { stage: 'generation' as const, experiment_id: id, configuration_hash: hash,
  key: `${scientificWorkKeyV2(id, hash, 'generation')}/manifest.json`, version_id: 'v1', sha256: hash };
function setup() {
  let claimed = false, sends = 0;
  const abort = new AbortController();
  const state = { cancelled: false, deadline: 200 };
  const store: any = {
    async claimStageCallback() { if (claimed) throw new Error('duplicate'); claimed = true; return artifact; },
    async inspect() { return { state, registration: { configurationHash: hash } }; }
  };
  const port = { async sendSuccess(token: string, output: string) {
    sends++; assert.equal(token, 'synthetic-secret'); assert.deepEqual(JSON.parse(output), artifact);
  } };
  return { store, port, abort, state, sends: () => sends,
    run: () => sendScientificCallbackV2(store, body, 'generation', 'bound-workflow', port, abort.signal, () => 100) };
}
test('callback sends accepted reference once; duplicate claim never sends', async () => {
  const f = setup(); assert.deepEqual(await f.run(), { acknowledged: true, artifact });
  await assert.rejects(f.run(), /duplicate/); assert.equal(f.sends(), 1);
});
test('lost claim response cannot become callback send', async () => {
  const f = setup(); f.store.claimStageCallback = async () => { throw new Error('lost committed reply'); };
  await assert.rejects(f.run(), /lost committed/); assert.equal(f.sends(), 0);
});
test('cancellation or expiry after claim prevents callback', async () => {
  for (const kind of ['cancelled', 'expired', 'abort']) {
    const f = setup(); f.store.claimStageCallback = async () => {
      if (kind === 'cancelled') f.state.cancelled = true;
      if (kind === 'expired') f.state.deadline = 100;
      if (kind === 'abort') f.abort.abort();
      return artifact;
    };
    await assert.rejects(f.run()); assert.equal(f.sends(), 0);
  }
});
test('unknown send outcome is sanitized and not retried', async () => {
  const f = setup(); let calls = 0;
  f.port.sendSuccess = async () => { calls++; throw new Error('synthetic-secret'); };
  await assert.rejects(f.run(), { message: 'scientific callback unconfirmed; reconcile workflow, do not resend' });
  await assert.rejects(f.run(), /duplicate/); assert.equal(calls, 1);
});
test('AWS transport refuses pre-aborted request without credentials or network', async () => {
  const port = scientificCallbackAwsV2(), abort = new AbortController(); abort.abort();
  try { await assert.rejects(port.sendSuccess('synthetic', '{}', abort.signal), { name: 'AbortError' }); }
  finally { port.close(); }
});
