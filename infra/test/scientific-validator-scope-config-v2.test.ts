import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { encodeValidatorScopeV2 } from '../lib/scientific-validator-scope-config-v2.js';
import { scientificStagesV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';

test('Node canonical bytes and hash accepted by real Python loader', () => {
  const hash = 'sha256:' + 'a'.repeat(64);
  const stages = scientificStagesV2.filter(s => s !== 'execution');
  const settings = Object.fromEntries(stages.map(s => [s, Buffer.from(JSON.stringify({
    experiment_id: 'v2-parity', ...(s === 'reduction' ? {
      configuration_hash: hash, kind: 'local-two-process-smoke' } : {}) }))]));
  const encoded = encodeValidatorScopeV2({ campaign: 'v2-parity', configuration_hash: hash,
    images: Object.fromEntries(scientificStagesV2.map(s => [s, hash])),
    settings: Object.fromEntries(stages.map(s => [s, settings[s].toString('base64')])),
    settings_hashes: Object.fromEntries(stages.map(s => [s, contentHash(settings[s])])),
    source_hash: hash, policy: 'multi_criteria', cloud_execution: false });
  const root = path.resolve('..');
  const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-c',
    'import sys; from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes; from adaptive_rho.scientific_validator_scope_v2 import scope_hash; print(scope_hash(load_scope_bytes(sys.stdin.buffer.read(),sys.argv[1])))',
    encoded.hash], { input: encoded.bytes, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PYTHONPATH: path.join(root, 'python') } });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.equal(result.stdout.trim(), encoded.hash);
});
test('scope encoder refuses unsupported values and non-ASCII strings', () => {
  for (const scope of [{ value: 1 }, { value: null }, { value: [] }, { value: 'ї' }])
    assert.throws(() => encodeValidatorScopeV2(scope));
});
