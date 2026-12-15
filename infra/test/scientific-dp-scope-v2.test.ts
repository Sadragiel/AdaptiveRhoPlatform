import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scientificDpStorageScopeV2, scientificDpIamV2, scientificAssemblyHashV2 } from '../lib/scientific-dp-scope-v2.js';
import { scientificCloudExecutionPartitionV2, scientificExecutionPartitionV2 } from '../lib/scientific-execution-partition-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const b = { campaign: 'v2-dp', configurationHash: 'sha256:' + 'a'.repeat(64), codeRevision: 'b'.repeat(40), assemblyHash: 'c'.repeat(64) };
const context = { context_id: 'ctx-1', curve_id: 'curve-1', subgroup_id: 'group-1' };
const policy = { configuration_hash: 'sha256:' + 'd'.repeat(64), walk_configuration: context };
test('DP scope matches C# storage key shape and binds code/configuration identities', () => {
  const scope = scientificDpStorageScopeV2(b, context, policy);
  assert.equal(scope, `v2-dp|ctx-1|curve-1|group-1|${policy.configuration_hash}|dp-shared-14A.1|${b.codeRevision}|${b.assemblyHash}`);
  const statement = scientificDpIamV2('000000000000', b);
  assert.deepEqual(statement.Action, ['dynamodb:GetItem', 'dynamodb:PutItem']);
  const pattern = statement.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'][0];
  const matches = (s: string) => s.startsWith('v2-dp|') && s.endsWith(`|dp-shared-14A.1|${b.codeRevision}|${b.assemblyHash}`);
  assert.ok(matches(scope)); assert.ok(!matches(scope.replace('v2-dp|', 'v2-dp-other|')));
  assert.ok(!matches(scope.slice(0, -1) + '0')); assert.equal(pattern.split('*').length, 2);
});
test('DP scope rejects IAM wildcard/delimiter injection and inconsistent curve', () => {
  for (const campaign of ['v2-*', 'v2-dp|foreign', 'v2-dp\n']) assert.throws(() => scientificDpIamV2('000000000000', { ...b, campaign }));
  for (const curve_id of ['curve|foreign', 'curve*', 'curve-2', 'curve-1\n'])
    assert.throws(() => scientificDpStorageScopeV2(b, { ...context, curve_id }, policy));
});
test('assembly inventory hashes ordinal DLL names and actual bytes, including changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scientific-dp-hash-'));
  try {
    await writeFile(join(root, 'Z.dll'), 'z'); await writeFile(join(root, 'A.dll'), 'a');
    const expected = contentHash(Buffer.from(`A.dll:${contentHash(Buffer.from('a')).slice(7)}\nZ.dll:${contentHash(Buffer.from('z')).slice(7)}`)).slice(7);
    assert.equal(await scientificAssemblyHashV2(join(root, 'Z.dll')), expected);
    await writeFile(join(root, 'A.dll'), 'changed'); assert.notEqual(await scientificAssemblyHashV2(join(root, 'Z.dll')), expected);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('cloud route requires explicit trusted boundary and cannot leak into legacy local entry', async () => {
  const runtime = { dotnetPath: process.execPath, workerDll: process.execPath, workerDllSha256: b.configurationHash,
    codeRevision: b.codeRevision, timeoutSeconds: 60, imageDigest: b.configurationHash };
  assert.throws(() => scientificExecutionPartitionV2(runtime, 'aws', b.campaign, b.configurationHash));
  assert.throws(() => scientificCloudExecutionPartitionV2({ ...runtime, codeRevision: 'e'.repeat(40) }, b));
  const run = scientificCloudExecutionPartitionV2(runtime, b);
  await assert.rejects(run('absent', AbortSignal.abort(), 'absent'));
});
