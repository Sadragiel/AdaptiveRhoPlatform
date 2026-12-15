import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedPublicSubnets } from '../lib/execution-deployment-input.js';
test('deployment subnet input preserves one or two reviewed IDs', () => {
  assert.deepEqual(reviewedPublicSubnets('subnet-a'), ['subnet-a']);
  assert.deepEqual(reviewedPublicSubnets('subnet-a,subnet-b'), ['subnet-a', 'subnet-b']);
});
test('deployment rejects six subnets, duplicates and malformed input without truncation', () => {
  for (const value of ['', 'subnet-a,subnet-b,subnet-c',
    'subnet-a,subnet-b,subnet-c,subnet-d,subnet-e,subnet-f',
    'subnet-a,subnet-a', 'subnet-a, subnet-b', 'subnet-a,', 'vpc-a'])
    assert.throws(() => reviewedPublicSubnets(value));
});
