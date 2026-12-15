import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScientificDispatchV2 } from '../lib/scientific-dispatch-v2.js';
import { parseScientificWorkV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
const hash = `sha256:${'a'.repeat(64)}`, id = 'v2-dispatch';
const work = parseScientificWorkV2(JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: id,
  configuration_hash: hash, dependencies: [], task_token: 'synthetic' }), 'generation');
const d = { version: '14B.scientific-dispatch.2', cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
  task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
  image_digest: hash, code_revision: 'a'.repeat(40), deadline: 100,
  settings: { key: `${scientificWorkKeyV2(id, hash, 'generation')}/settings/${hash.slice(7)}`, version_id: 'v1', sha256: hash, bytes: 2 } };
test('dispatch canonicalization is immutable and independent of supplied key order', () => {
  const parsed = parseScientificDispatchV2(Object.fromEntries(Object.entries(d).reverse()), work);
  assert.equal(JSON.stringify(parsed), JSON.stringify(d)); assert.ok(Object.isFrozen(parsed.settings));
});
test('dispatch rejects foreign account, mutable settings, oversize configuration and extra fields', () => {
  for (const value of [{ ...d, task_definition: d.task_definition.replace('000000000000', '111111111111') },
    { ...d, settings: { ...d.settings, version_id: 'null' } }, { ...d, settings: { ...d.settings, bytes: 262145 } },
    { ...d, settings: { ...d.settings, key: 'foreign' } }, { ...d, command: 'arbitrary' }, { ...d, code_revision: 'latest' }]) {
    assert.throws(() => parseScientificDispatchV2(value, work));
  }
});
