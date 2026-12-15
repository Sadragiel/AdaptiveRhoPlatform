import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {adaptiveReleaseSourceInventoryPaths} from '../scripts/support/adaptive-release-source-inventory.js';

test('grouped-cutover approval binds the complete release implementation boundary',()=>{
 const paths=adaptiveReleaseSourceInventoryPaths(resolve(__dirname,'../..'));
 assert.deepEqual(paths,[...paths].sort());
 assert.equal(new Set(paths).size,paths.length);
 for(const required of [
  'infra/lib/adaptive-runtime-renewal.ts',
  'infra/scripts/support/adaptive-runtime-release-ports.ts',
  'infra/scripts/support/adaptive-release-cfn-transport.ts',
  'infra/scripts/support/adaptive-release-aws-session.ts',
  'infra/scripts/support/adaptive-release-source-inventory.ts',
  'infra/scripts/support/adaptive-release-milestone-history.ts',
  'infra/scripts/prepare-adaptive-release-execution-proposal-local.ts',
  'infra/scripts/run-adaptive-release-production.ts',
 ]) assert(paths.includes(required),required);
});
