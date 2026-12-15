import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificRuntimeResourcesV2 } from '../lib/scientific-runtime-resources-v2.js';
import { scientificPythonImageUpdateV2, correctedScientificPythonImageV2 } from '../lib/scientific-python-image-update-v2.js';
const account = '000000000000';
function fixture() {
  return { Description: 'preserved', Resources: scientificRuntimeResourcesV2(account, {
    campaign: 'v2-runtime-review', configurationHash: `sha256:${'a'.repeat(64)}`,
    codeRevision: '6d7b466af25e52d419254740b9fa75e9983b02d9',
    assemblyHash: '1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a' }) };
}
test('only five Python image fields change, no original mutation or resource addition', () => {
  const original = fixture(), before = structuredClone(original);
  const result = scientificPythonImageUpdateV2(original, account);
  assert.deepEqual(original, before); assert.equal(result.changedLogicalIds.length, 5);
  assert.deepEqual(Object.keys(result.template.Resources), Object.keys(original.Resources));
  for (const [id, resource] of Object.entries(original.Resources)) {
    if (!result.changedLogicalIds.includes(id)) assert.deepEqual(result.template.Resources[id], resource);
    else assert.ok(result.template.Resources[id].Properties.ContainerDefinitions[0].Image.endsWith('@' + correctedScientificPythonImageV2));
  }
});
test('reject absent, foreign, already-updated and multi-container definitions', () => {
  for (const mutate of [
    (t: any) => { delete t.Resources.ScientificV2TrainingTask; },
    (t: any) => { t.Resources.ScientificV2TrainingTask.Properties.ContainerDefinitions[0].Image = 'foreign'; },
    (t: any) => { t.Resources.ScientificV2TrainingTask.Properties.ContainerDefinitions.push({}); },
  ]) { const t = fixture(); mutate(t); assert.throws(() => scientificPythonImageUpdateV2(t, account)); }
  assert.throws(() => scientificPythonImageUpdateV2(scientificPythonImageUpdateV2(fixture(), account).template, account));
});
test('reject transforms and wrong account', () => {
  assert.throws(() => scientificPythonImageUpdateV2({ ...fixture(), Transform: 'anything' }, account));
  assert.throws(() => scientificPythonImageUpdateV2(fixture(), '123'));
  assert.throws(() => scientificPythonImageUpdateV2(fixture(), '111111111111'));
});
