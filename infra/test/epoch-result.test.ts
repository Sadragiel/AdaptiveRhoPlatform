import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyEpochResult } from '../lib/epoch-result.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { fixture, encode, packed } from './epoch-result-fixture.js';
test('epoch result verifies nested provenance and known answer without database mutations', () => {
  const f = fixture(); const checked = verifyEpochResult(encode(f.input), encode(f.result), f.expected);
  assert.equal(checked.knownAnswerMatched, true); assert.equal(checked.discreteLog, '203'); assert.ok(Object.isFrozen(checked));
});
test('foreign epoch, token, partition, image and extra fields reject even with recomputed outer digest', () => {
  const f = fixture();
  for (const change of [{ epoch_id: 'other' }, { launch_token: 'other' }, { partition_index: 1 }, { image_digest: `sha256:${'f'.repeat(64)}` }, { unexpected: true }]) {
    const bytes = encode({ ...f.result, ...change });
    assert.throws(() => verifyEpochResult(encode(f.input), bytes, { ...f.expected, resultSha256: contentHash(bytes) }));
  }
});
test('bad inner hash, incomplete manifest and wrong known answer fail closed', () => {
  const f = fixture();
  f.result.files['runtime.json'].sha256 = `sha256:${'0'.repeat(64)}`;
  let bytes = encode(f.result);
  assert.throws(() => verifyEpochResult(encode(f.input), bytes, { ...f.expected, resultSha256: contentHash(bytes) }));
  f.result.files['runtime.json'] = packed({});
  f.scientific.discrete_log = '204';
  f.result.files['result.json'] = packed(f.scientific);
  f.result.files['manifest.json'] = packed({ ...f.manifest, result_sha256: f.result.files['result.json'].sha256 });
  bytes = encode(f.result);
  assert.throws(() => verifyEpochResult(encode(f.input), bytes, { ...f.expected, resultSha256: contentHash(bytes) }), /known-answer/);
  f.result.files['manifest.json'] = packed({ ...f.manifest, complete: false });
  bytes = encode(f.result);
  assert.throws(() => verifyEpochResult(encode(f.input), bytes, { ...f.expected, resultSha256: contentHash(bytes) }));
});
test('outer corruption and unverified result carrying scalar reject', () => {
  const f = fixture(); assert.throws(() => verifyEpochResult(encode(f.input), Buffer.from('{}'), f.expected));
  f.scientific.verified = false; f.result.files['result.json'] = packed(f.scientific);
  f.result.files['manifest.json'] = packed({ ...f.manifest, result_sha256: f.result.files['result.json'].sha256 });
  const bytes = encode(f.result);
  assert.throws(() => verifyEpochResult(encode(f.input), bytes, { ...f.expected, resultSha256: contentHash(bytes) }), /unverified/);
});
