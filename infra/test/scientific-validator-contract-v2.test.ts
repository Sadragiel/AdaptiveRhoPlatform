import test from 'node:test';
import assert from 'node:assert/strict';
import { buildValidatorContractV2 } from '../lib/scientific-validator-contract-v2.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';

const hash = `sha256:${'a'.repeat(64)}`, id = 'v2-contract';
const refs = scientificStagesV2.map(stage => ({ stage, experiment_id: id, configuration_hash: hash,
  key: scientificWorkKeyV2(id, hash, stage) + '/manifest.json', version_id: 'version-one', sha256: hash }));
test('six stage contracts contain exact ordered immutable ancestry and no bearer token', () => {
  for (const [i, ref] of refs.entries()) {
    const data = JSON.parse(Buffer.from(buildValidatorContractV2(ref, refs.slice(0, i))).toString());
    assert.deepEqual(Object.keys(data), ['schema_version', 'stage', 'experiment_id', 'configuration_hash', 'refs']);
    assert.deepEqual(data.refs, refs.slice(0, i + 1));
  }
});
test('foreign, missing, reordered and extra-field references fail closed', () => {
  assert.throws(() => buildValidatorContractV2(refs[1], []));
  assert.throws(() => buildValidatorContractV2(refs[2], [refs[1], refs[0]]));
  assert.throws(() => buildValidatorContractV2(refs[1], [{ ...refs[0], experiment_id: 'v2-other' }]));
  assert.throws(() => buildValidatorContractV2({ ...refs[0], task_token: 'forbidden' } as any, []));
});
