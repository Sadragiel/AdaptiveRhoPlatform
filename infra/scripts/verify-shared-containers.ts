import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdtemp, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { contentHash } from '../lib/cloud-worker-contract.js';
const exec = promisify(execFile);
async function main() {
  const [buildPath, emulator] = process.argv.slice(2);
  if (!/^adaptive-rho-durable-[a-f0-9]{32}$/.test(emulator ?? '')) throw new Error('explicit local emulator required');
  const build = resolve(buildPath), root = resolve('..');
  const image = (await readFile(join(build, 'image-id.txt'), 'utf8')).trim();
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const docker = (args: string[]) => exec('docker', args, { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true });
  const inspect = JSON.parse((await docker(['image', 'inspect', image])).stdout)[0];
  assert.equal(inspect.Config.User, '65532:65532'); assert.ok(inspect.Config.Volumes['/tmp']);
  const binding = (await docker(['port', emulator, '8000'])).stdout.trim(); assert.match(binding, /^127\.0\.0\.1:[0-9]+$/);
  const client = new DynamoDBClient({ endpoint: `http://${binding}`, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  const output = await mkdtemp(join(root, 'artifacts/step14a/shared-containers-'));
  const id = `containers-${randomUUID()}`;
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const runtime = JSON.parse(await readFile(join(build, 'runtime.json'), 'utf8'));
  const bundle = { schema_version: '14A.1', experiment_id: id, configuration_hash: JSON.parse(policy.toString()).configuration_hash,
    code_revision: runtime.code_revision, context: { base64: context.toString('base64'), sha256: contentHash(context) },
    policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
    settings: { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 } };
  const input = join(output, 'bundle.json'); await writeFile(input, JSON.stringify(bundle), { flag: 'wx' });
  const containers: string[] = [];
  async function run(partition: number, suffix: string, shared = true) {
    const dir = join(output, suffix); await mkdir(dir);
    const name = `adaptive-rho-${id}-${suffix}`; containers.push(name);
    await docker(['run', '--detach', '--name', name, '--pull', 'never', '--network', shared ? `container:${emulator}` : 'none',
      '--cpus', '1', '--memory', '512m', '--pids-limit', '128', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--mount', `type=bind,src=${input},dst=/input/bundle.json,readonly`, '--mount', `type=bind,src=${dir},dst=/output`,
      image, shared ? '--local-shared' : '--local', ...(shared ? [String(partition)] : [])]);
    // Intentionally use image VOLUME /tmp, not a tmpfs override: exercise non-root scratch ownership.
    const code = (await docker(['wait', name])).stdout.trim(); assert.equal(code, '0', `container ${suffix} failed`);
    const bytes = await readFile(join(dir, 'result-bundle.json'));
    const b = JSON.parse(bytes.toString()), resultBytes = Buffer.from(b.files['result.json'].base64, 'base64');
    const manifest = JSON.parse(Buffer.from(b.files['manifest.json'].base64, 'base64').toString());
    assert.equal(contentHash(resultBytes), manifest.result_sha256);
    assert.equal(b.partition_index, shared ? partition : null);
    assert.equal(b.input_sha256, contentHash(Buffer.from(JSON.stringify(bundle))));
    return JSON.parse(resultBytes.toString());
  }
  try {
    const results = await Promise.all([run(0, 'p0'), run(1, 'p1')]);
    assert.ok(results.some(r => r.verified && r.discrete_log === '203'));
    const doc = DynamoDBDocumentClient.from(client);
    const points = await doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points', ConsistentRead: true }));
    assert.ok(!points.LastEvaluatedKey);
    const proof = points.Items?.find(p => p.scope.includes(id) && p.point === 'CROSS_PARTITION_PROOF'); assert.ok(proof);
    const first = JSON.parse(proof.first_record), second = JSON.parse(proof.second_record);
    assert.notEqual(Number(first.walk_id.slice(5)) % 2, Number(second.walk_id.slice(5)) % 2);
    assert.equal(first.x, second.x); assert.equal(first.y, second.y); assert.equal(proof.scalar, '203');
    const replay = await run(0, 'replay'); assert.equal(replay.discrete_log, '203'); assert.equal(replay.verified, true);
    const after = await doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points', ConsistentRead: true }));
    assert.equal(after.Items?.filter(p => p.scope.includes(id)).length, points.Items?.filter(p => p.scope.includes(id)).length);
    const isolated = await run(0, 'network-none', false); assert.equal(isolated.verified, true); assert.equal(isolated.discrete_log, '203');
    await writeFile(join(output, 'cross-partition-proof.json'), JSON.stringify(proof, null, 2), { flag: 'wx' });
    await writeFile(join(output, 'evidence.json'), JSON.stringify({ status: 'passed', aws_calls: false,
      image_identifier: image, docker_config_id: inspect.Id, code_revision: runtime.code_revision,
      input_sha256: contentHash(Buffer.from(JSON.stringify(bundle))), worker_dll_sha256: runtime.worker_dll_sha256,
      simultaneous_linux_containers: 2, non_root_readonly: true, volume_scratch_without_override: true,
      cross_partition_collision: true, verified_discrete_log: '203', restarted_partition_no_new_points: true,
      network_none_known_answer: true, services: 'real local DynamoDB; no SQS/S3/ECS/SFN services' }, null, 2), { flag: 'wx' });
    console.log(`SHARED_CONTAINERS_VERIFIED ${output}`);
  } finally {
    client.destroy();
    for (const name of containers) {
      // Scoped cleanup: only containers generated above; preserve output bind mounts.
      await docker(['stop', '--time', '5', name]).catch(() => {});
      const state = JSON.parse((await docker(['inspect', name])).stdout)[0].State;
      if (!state.Running) await docker(['rm', '--volumes', name]);
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
