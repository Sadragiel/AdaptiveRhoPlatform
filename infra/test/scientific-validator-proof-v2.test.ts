import assert from 'node:assert/strict';
import test from 'node:test';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { bindControllerProofV2 } from '../lib/scientific-validator-proof-v2.js';

test('pilot execution binds all 383 files inside the existing wire limit', () => {
  const files = new Map(Array.from({ length: 383 }, (_, i) =>
    [`prepared/primary/units/unit-${i}/configuration.json`, Buffer.from(`result-${i}`)]));
  const contract = Buffer.from('{"stage":"execution"}');
  const hash = contentHash(contract), snapshot = { revision: 18, digest: hash };
  assert.throws(() => bindControllerProofV2(contract, hash, snapshot, files), /invalid controller proof inputs/);
  const wire = bindControllerProofV2(contract, hash, snapshot, files, true);
  assert.ok(wire.byteLength <= 65536);
  assert.deepEqual(wire, bindControllerProofV2(contract, hash, snapshot, new Map([...files].reverse()), true));
  const envelope = JSON.parse(Buffer.from(wire).toString());
  const proof = Buffer.from(envelope.proof_base64, 'base64');
  assert.equal(envelope.proof_hash, contentHash(proof));
  assert.deepEqual(JSON.parse(proof.toString()).execution_file_inventory, {
    count: 383,
    sha256: contentHash(Buffer.from(JSON.stringify([...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([name, bytes]) => [name, contentHash(bytes)])))),
  });
  files.set('prepared/primary/units/unit-0/configuration.json', Buffer.from('mutated'));
  assert.notDeepEqual(wire, bindControllerProofV2(contract, hash, snapshot, files, true));
  assert.throws(() => bindControllerProofV2(contract, hash, snapshot,
    new Map(Array.from({length: 4097}, (_, i) => [String(i), Buffer.alloc(0)])), true), /invalid controller proof inputs/);
});

test('smoke, previously supported pilot proofs and reduction retain their payload bytes', () => {
  const raw = Buffer.from('{}');
  const hash = contentHash(raw), snapshot = { revision: 1, digest: hash };
  for (const files of [new Map([['result.json', raw]]), null]) {
    assert.deepEqual(bindControllerProofV2(raw, hash, snapshot, files),
      bindControllerProofV2(raw, hash, snapshot, files, true));
  }
});
