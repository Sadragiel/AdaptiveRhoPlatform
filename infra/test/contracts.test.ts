import assert from 'node:assert/strict';
import test from 'node:test';
import { isExperimentId, isIdempotentReplay, mayRequestCancellation, parseSubmission } from '../lambda/contracts.js';

const valid = {
  schema_version: '1.0.0', experiment_id: 'experiment-01',
  configuration_hash: `sha256:${'a'.repeat(64)}`, idempotency_key: 'request-01',
  estimated_cost_usd: 0.25, mode: 'smoke'
};

test('submission validation is strict and cost bounded', () => {
  assert.equal(parseSubmission(valid, 1).experiment_id, 'experiment-01');
  assert.throws(() => parseSubmission({ ...valid, estimated_cost_usd: 1.01 }, 1), /cap/);
  assert.throws(() => parseSubmission({ ...valid, unexpected: true }, 1), /unknown/);
  assert.throws(() => parseSubmission({ ...valid, configuration_hash: 'bad' }, 1), /configuration_hash/);
});

test('only non-terminal experiments can be cancelled', () => {
  assert.equal(mayRequestCancellation('RUNNING'), true);
  for (const status of ['SUCCEEDED', 'FAILED', 'CANCELLED']) assert.equal(mayRequestCancellation(status), false);
});

test('identifiers and idempotent replay are fail closed', () => {
  assert.equal(isExperimentId('safe-01'), true);
  assert.equal(isExperimentId('../unsafe'), false);
  assert.equal(isIdempotentReplay('request-01', 'request-01'), true);
  assert.equal(isIdempotentReplay(undefined, 'request-01'), false);
});
