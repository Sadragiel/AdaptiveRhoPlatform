import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import {archivedDryRunArgs} from './fixtures/archived-dry-run.js';
const exec = promisify(execFile);
const script = resolve(__dirname, '../scripts/run-interruption-step14b-smoke.ts');
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  AWS_EC2_METADATA_DISABLED: 'true' };
test('interruption dry-run validates pinned proposal without AWS credentials', async () => {
  const result = await exec(process.execPath, archivedDryRunArgs(script),
    { env, timeout: 20000, windowsHide: true });
  const record = JSON.parse(result.stdout.trim());
  assert.equal(record.mode, 'dry-run');
  assert.equal(record.experiment, 'step14b-interrupt-20260911');
  assert.equal(record.totalStarts, 3); assert.equal(record.reservedMicroUsd, 122680);
});
test('interruption CLI refuses old approval flag and extra arguments before AWS', async () => {
  for (const args of [['--execute-approved-home-smoke'], ['--execute-approved-fault-smoke'], ['--execute-approved-signal-smoke'], ['--execute-approved-two-start-smoke'], ['--execute-approved-diagnostic-smoke'], ['--dry-run', '--execute-approved-interruption-smoke']]) {
    await assert.rejects(exec(process.execPath, ['--import', 'tsx', script, ...args],
      { env, timeout: 20000, windowsHide: true }), (error: any) => {
      const record = JSON.parse(error.stderr.trim());
      assert.equal(record.failed, true); assert.equal(record.errorType, 'AssertionError');
      assert.equal(error.stdout.trim(), ''); return true;
    });
  }
});
