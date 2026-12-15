import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScientificWorkV2, parseScientificBoundWorkV2 } from '../lib/scientific-work-contract-v2.js';
import { sendScientificCallbackV2 } from '../lib/scientific-callback-v2.js';
const raw = { schema_version: '2.0.0', task_class: 'generation', experiment_id: 'v2-view',
  configuration_hash: `sha256:${'a'.repeat(64)}`, dependencies: [], task_token: 'synthetic-capability' };
const full = parseScientificWorkV2(JSON.stringify(raw), 'generation');
const { task_token, ...identity } = raw;
const view = JSON.stringify({ ...identity, callback_token_hash: full.callbackTokenHash });
test('worker view preserves identity/hash without carrying callback capability', () => {
  const parsed = parseScientificBoundWorkV2(view, 'generation');
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), JSON.parse(JSON.stringify(full)));
  assert.equal(parsed.callbackTokenHash, full.callbackTokenHash);
  assert.throws(() => parsed.taskToken, /no callback/);
  assert.ok(!view.includes(task_token));
});
test('queue parser and callback sender refuse worker view before any store mutation', async () => {
  assert.throws(() => parseScientificWorkV2(view, 'generation'));
  const store: any = { async claimStageCallback() { assert.fail('must not claim callback'); } };
  await assert.rejects(sendScientificCallbackV2(store, view, 'generation', 'workflow',
    { async sendSuccess() { assert.fail('must not send'); } }, new AbortController().signal));
});
test('ambiguous token/hash envelope and malformed hash are refused', () => {
  assert.throws(() => parseScientificBoundWorkV2(JSON.stringify({ ...raw, callback_token_hash: full.callbackTokenHash }), 'generation'));
  assert.throws(() => parseScientificBoundWorkV2(JSON.stringify({ ...identity, callback_token_hash: 'invalid' }), 'generation'));
});
