import test from 'node:test';
import assert from 'node:assert/strict';
import { scientificWorkerIamV2 } from '../lib/scientific-worker-iam-v2.js';
const hash = 'sha256:' + 'a'.repeat(64);
test('training draft reads ancestors but writes only its own exact campaign/configuration', () => {
  const role = scientificWorkerIamV2('000000000000', 'review-only', hash, 'training');
  const [read, write, db, claim] = role.PolicyDocument.Statement;
  assert.equal(role.RoleName, 'adaptive-rho-dev-scientific-training-v2');
  assert.deepEqual(read.Action, ['s3:GetObjectVersion']);
  assert.equal(read.Resource.length, 7);
  assert.ok(read.Resource.every(r => /\/jobs\/v2\/(generation|evaluation|training)\/review-only\//.test(r)));
  assert.ok(write.Resource.every(r => r.includes('/jobs/v2/training/review-only/')));
  assert.equal(write.Resource.length, 2);
  assert.deepEqual(db.Action, ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem']);
  assert.ok('ForAllValues:StringEquals' in db.Condition);
  assert.deepEqual(db.Condition['ForAllValues:StringEquals'], { 'dynamodb:LeadingKeys': ['SCIENTIFIC_CAMPAIGN#review-only', 'SCIENTIFIC_WORKER_CLAIM#review-only#training'] });
  assert.deepEqual(claim.Action, ['dynamodb:PutItem']);
  assert.ok('ForAllValues:StringEquals' in claim.Condition);
  assert.deepEqual(claim.Condition['ForAllValues:StringEquals'], { 'dynamodb:LeadingKeys': ['SCIENTIFIC_WORKER_CLAIM#review-only#training'] });
  const text = JSON.stringify(role);
  for (const forbidden of ['iam:', 'ecs:RunTask', 'Delete', 'UpdateItem', 'Scan', 'ListBucket', 'MONTH#', 'EXPERIMENT#', 'jobs/execution'])
    assert.ok(!text.includes(forbidden), forbidden);
});
test('generation has no ancestor permissions; malformed and wildcard scope is refused', () => {
  assert.equal(scientificWorkerIamV2('000000000000', 'review-only', hash, 'generation').PolicyDocument.Statement[0].Resource.length, 3);
  for (const id of ['*', '../other', 'x\n']) assert.throws(() => scientificWorkerIamV2('000000000000', id, hash, 'training'));
  assert.throws(() => scientificWorkerIamV2('*', 'review-only', hash, 'training'));
  assert.throws(() => scientificWorkerIamV2('000000000000', 'review-only', 'sha256:*', 'training'));
});
