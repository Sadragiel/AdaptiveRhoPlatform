import assert from 'node:assert/strict';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runBoundedProcess } from '../lib/scientific-worker.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
async function main() {
  const [endpoint, dotnet, dll, revision] = process.argv.slice(2);
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint ?? '') || !/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('local endpoint required');
  const client = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  for (let attempt = 0; ; attempt++) {
    try { await client.send(new ListTablesCommand({})); break; } catch (e) { if (attempt > 20) throw e; await delay(250); }
  }
  await client.send(new CreateTableCommand({ TableName: 'adaptive-rho-dev-distinguished-points', BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'scope', AttributeType: 'S' }, { AttributeName: 'point', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'scope', KeyType: 'HASH' }, { AttributeName: 'point', KeyType: 'RANGE' }] }));
  const root = resolve('..'), output = await mkdtemp(join(root, 'artifacts/step14a/shared-points-'));
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const runs: string[] = [];
  for (let i = 0; i < 2; i++) {
    const workspace = join(output, `partition-${i}`); runs.push(workspace);
    await mkdir(join(workspace, 'artifacts/input'), { recursive: true });
    await writeFile(join(workspace, 'artifacts/input/context.json'), context);
    await writeFile(join(workspace, 'artifacts/input/policy.json'), policy);
    await writeFile(join(workspace, 'run.json'), JSON.stringify({ schema_version: '1.0.0', runner_version: 'step14a.1',
      experiment_id: 'step14a-shared-points', context_path: 'artifacts/input/context.json', selected_policy_path: 'artifacts/input/policy.json',
      expected_policy_sha256: contentHash(policy), output_root: 'artifacts/output', worker_count: 1, walk_count: 512,
      distinguished_bits: 3, max_segment_steps: 1024, batch_size: 16, queue_capacity: 8, lease_milliseconds: 30000,
      max_lease_attempts: 3, durable_store: false }));
  }
  const run = (index: number) => runBoundedProcess({ executable: dotnet, args: [dll, 'run-shared', join(runs[index], 'run.json'),
    '--workspace', runs[index], '--timeout-seconds', '60', '--partition-index', String(index), '--partition-count', '2',
    '--code-revision', revision, '--dynamodb', endpoint], cwd: runs[index], timeoutMilliseconds: 60000, signal: new AbortController().signal });
  await Promise.all([run(0), run(1)]);
  const doc = DynamoDBDocumentClient.from(client);
  const scan = await doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points', ConsistentRead: true }));
  assert.ok(!scan.LastEvaluatedKey, 'small smoke must fit one page');
  const solution = scan.Items?.find(i => i.point === 'SOLUTION'); assert.equal(solution?.scalar, '203');
  const proof = scan.Items?.find(i => i.point === 'CROSS_PARTITION_PROOF'); assert.ok(proof);
  const first = JSON.parse(proof.first_record), second = JSON.parse(proof.second_record);
  assert.notEqual(Number(first.walk_id.slice(5)) % 2, Number(second.walk_id.slice(5)) % 2);
  assert.equal(first.x, second.x); assert.equal(first.y, second.y); assert.equal(proof.scalar, '203');
  const count = scan.Items!.length;
  await run(0); // Separate restarted OS process replays the same partition.
  const replay = await doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points', ConsistentRead: true }));
  assert.equal(replay.Items!.length, count);
  const result = JSON.parse(await readFile(join(runs[0], 'artifacts/output/result.json'), 'utf8'));
  assert.equal(result.verified, true); assert.equal(result.discrete_log, '203');
  await writeFile(join(output, 'cross-partition-proof.json'), JSON.stringify(proof, null, 2));
  await writeFile(join(output, 'evidence.json'), JSON.stringify({ status: 'passed', processes: 2, restarted_processes: 1,
    backend: 'real-loopback-dynamodb', discrete_log: '203', cross_partition_collision: true,
    restart_did_not_add_records: true, stored_rows: count, worker_dll_sha256: contentHash(await readFile(dll)),
    context_sha256: contentHash(context), policy_sha256: contentHash(policy), code_revision: revision, aws_calls: false }, null, 2));
  client.destroy(); console.log(`SHARED_POINTS_VERIFIED ${output}`);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
