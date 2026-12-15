import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentHash, parseWorkMessage, taskClasses, workKey } from '../lib/cloud-worker-contract.js';
import { parseScientificWorkV2, scientificStagesV2, scientificWorkKeyV2, verifyStageManifestBytesV2 } from '../lib/scientific-work-contract-v2.js';

const config = `sha256:${'a'.repeat(64)}`;
const bytes = Buffer.from('{}');
function envelope(stage: typeof scientificStagesV2[number]) {
  return { schema_version: '2.0.0', task_class: stage, experiment_id: 'fixture', configuration_hash: config,
    task_token: 'private-token', dependencies: scientificStagesV2.slice(0, scientificStagesV2.indexOf(stage)).map(s => ({
      stage: s, experiment_id: 'fixture', configuration_hash: config,
      key: `${scientificWorkKeyV2('fixture', config, s)}/manifest.json`, version_id: 'version-1', sha256: contentHash(bytes),
    })) };
}
test('v2 accepts all six stages with immutable ordered ancestry and private token', () => {
  for (const stage of scientificStagesV2) {
    const parsed = parseScientificWorkV2(JSON.stringify(envelope(stage)), stage);
    assert.equal(parsed.taskToken, 'private-token');
    assert.ok(!JSON.stringify(parsed).includes('private-token'));
    assert.ok(Object.isFrozen(parsed.dependencies));
    for (const ref of parsed.dependencies) { assert.ok(Object.isFrozen(ref)); verifyStageManifestBytesV2(ref, bytes); }
  }
});
test('v1 remains five-class and rejects v2; namespaces do not overlap', () => {
  assert.deepEqual(taskClasses, ['generation', 'evaluation', 'selection', 'execution', 'reduction']);
  assert.throws(() => parseWorkMessage(JSON.stringify(envelope('execution')), 'execution'));
  assert.notEqual(workKey({ experimentId: 'fixture', taskClass: 'execution', configurationHash: config }),
    scientificWorkKeyV2('fixture', config, 'execution'));
});
test('v2 rejects missing training, reordered ancestry, cross-run and mutable refs', () => {
  for (const mutate of [
    (v: any) => v.dependencies.pop(),
    (v: any) => v.dependencies.reverse(),
    (v: any) => { v.dependencies[0].experiment_id = 'other'; },
    (v: any) => { v.dependencies[0].configuration_hash = `sha256:${'b'.repeat(64)}`; },
    (v: any) => { v.dependencies[0].version_id = 'null'; },
    (v: any) => { v.dependencies[0].key += '/../../other'; },
    (v: any) => { v.dependencies[0].extra = true; },
  ]) {
    const value = envelope('selection'); mutate(value);
    assert.throws(() => parseScientificWorkV2(JSON.stringify(value), 'selection'));
  }
});
test('v2 fails closed on malformed envelopes and corrupted manifest bytes', () => {
  for (const mutate of [
    (v: any) => { v.schema_version = '1.0.0'; },
    (v: any) => { v.task_class = 'execution'; },
    (v: any) => { v.task_token = 'secret\n'; },
    (v: any) => { v.extra = true; },
    (v: any) => { v.experiment_id = '../escape'; },
  ]) {
    const value = envelope('training'); mutate(value);
    assert.throws(() => parseScientificWorkV2(JSON.stringify(value), 'training'));
  }
  assert.throws(() => parseScientificWorkV2('x'.repeat(262145), 'training'));
  assert.throws(() => parseScientificWorkV2('{', 'training'));
  assert.throws(() => verifyStageManifestBytesV2(envelope('training').dependencies[0], Buffer.from('changed')));
});
