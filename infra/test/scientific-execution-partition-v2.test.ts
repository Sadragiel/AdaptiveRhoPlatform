import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificExecutionPartitionV2 } from '../lib/scientific-execution-partition-v2.js';
const runtime = { dotnetPath: process.execPath, workerDll: process.execPath,
  workerDllSha256: `sha256:${'a'.repeat(64)}`, codeRevision: 'a'.repeat(40), timeoutSeconds: 60 };
const hash = `sha256:${'b'.repeat(64)}`;
test('scientific partition bridge rejects AWS and arbitrary endpoints before I/O', () => {
  for (const endpoint of ['aws', 'https://example.org', 'http://169.254.170.2:80', 'http://localhost:8000'])
    assert.throws(() => scientificExecutionPartitionV2(runtime, endpoint, 'v2-test', hash), /local execution/);
});
test('scientific partition bridge rejects mismatched scope and initial cancellation', async () => {
  assert.throws(() => scientificExecutionPartitionV2(runtime, 'http://127.0.0.1:8000', 'legacy', hash));
  const run = scientificExecutionPartitionV2(runtime, 'http://127.0.0.1:8000', 'v2-test', hash);
  await assert.rejects(run('absent', AbortSignal.abort(), 'absent'));
});
