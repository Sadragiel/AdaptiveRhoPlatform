import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificRuntimePreviewV2 } from '../lib/scientific-runtime-preview-v2.js';
const account = '000000000000';
const boundary = { campaign: 'v2-runtime-review', configurationHash: `sha256:${'a'.repeat(64)}`,
  codeRevision: '6d7b466af25e52d419254740b9fa75e9983b02d9', assemblyHash: '1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a' };
const base = { AWSTemplateFormatVersion: '2010-09-09', Parameters: { Existing: { Type: 'String' } },
  Metadata: { review: 'preserve' }, Outputs: { Value: { Value: { Ref: 'OldLog' } } },
  Resources: { OldLog: { Type: 'AWS::Logs::LogGroup', DeletionPolicy: 'Retain', Properties: { LogGroupName: '/old', RetentionInDays: 7 } } } };
test('preview adds exactly19 and preserves every original section/resource without mutation', () => {
  const raw = JSON.stringify(base), result = scientificRuntimePreviewV2(raw, account, boundary);
  assert.equal(result.additions.length, 19); assert.equal(Object.keys(result.template.Resources).length, 20);
  assert.deepEqual(result.preservedResources, ['OldLog']); assert.equal(result.executionAuthorized, false);
  assert.equal(result.liveInventoryRequired, true);
  assert.deepEqual(result.template.Resources.OldLog, base.Resources.OldLog);
  for (const field of ['Parameters', 'Metadata', 'Outputs', 'AWSTemplateFormatVersion'])
    assert.deepEqual(result.template[field], (base as any)[field]);
  assert.equal(JSON.stringify(base), raw);
  assert.deepEqual(scientificRuntimePreviewV2(raw, account, boundary), result);
  assert.notEqual(result.baseSha256, result.templateSha256);
});
test('logical, parameter and literal physical name collisions refuse instead of replacing', () => {
  const preview = scientificRuntimePreviewV2(JSON.stringify(base), account, boundary);
  assert.throws(() => scientificRuntimePreviewV2(JSON.stringify(preview.template), account, boundary), /logical ID/);
  assert.throws(() => scientificRuntimePreviewV2(JSON.stringify({ ...base,
    Parameters: { ScientificV2GenerationRole: { Type: 'String' } } }), account, boundary), /logical ID/);
  for (const [Type, field, value] of [
    ['AWS::IAM::Role', 'RoleName', 'adaptive-rho-dev-scientific-generation-v2'],
    ['AWS::Logs::LogGroup', 'LogGroupName', '/adaptive-rho/dev/scientific-v2/generation'],
    ['AWS::ECS::TaskDefinition', 'Family', 'adaptive-rho-dev-scientific-generation'],
  ]) assert.throws(() => scientificRuntimePreviewV2(JSON.stringify({ ...base,
    Resources: { OtherId: { Type, Properties: { [field]: value } } } }), account, boundary), /physical name/);
});
test('malformed, empty and macro templates refuse before a preview can be used', () => {
  for (const value of ['{', 'null', '[]', '{}', '{"Resources":{}}',
    JSON.stringify({ ...base, Transform: 'AWS::Serverless-2016-10-31' }), '{"Resources":{"Broken":null}}'])
    assert.throws(() => scientificRuntimePreviewV2(value, account, boundary));
});
