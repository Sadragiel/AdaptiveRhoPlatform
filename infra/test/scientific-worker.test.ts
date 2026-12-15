import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { contentHash, WorkIdentity } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle, runBoundedProcess, executionHandler, ScientificRuntime } from '../lib/scientific-worker.js';
import { executionProfileHash, serializeEpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';
import { submitExecution } from '../lib/execution-submission.js';
import { DurableAdmission, Admission } from '../lib/durable-execution.js';
import { SFNClient } from '@aws-sdk/client-sfn';
const revision = 'a'.repeat(40);
async function bundle() {
  const root = resolve('..');
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const work: WorkIdentity = { experimentId: 'bundle-test', taskClass: 'execution', configurationHash: JSON.parse(policy.toString()).configuration_hash };
  const b = { schema_version: '14A.1', experiment_id: work.experimentId, configuration_hash: work.configurationHash,
    code_revision: revision, context: { base64: context.toString('base64'), sha256: contentHash(context) },
    policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
    settings: { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 } };
  return { b, work };
}
test('scientific bundle verifies pinned bytes, provenance and bounded settings', async () => {
  const { b, work } = await bundle();
  assert.equal(parseScientificBundle(Buffer.from(JSON.stringify(b)), work, revision).bundle.experiment_id, work.experimentId);
  for (const invalid of [{ ...b, command: 'bad' }, { ...b, code_revision: 'b'.repeat(40) },
    { ...b, context: { ...b.context, sha256: `sha256:${'0'.repeat(64)}` } },
    { ...b, settings: { ...b.settings, walk_count: 10000000 } }])
    assert.throws(() => parseScientificBundle(Buffer.from(JSON.stringify(invalid)), work, revision));
});

test('epoch runtime rejects unsupported scope and mismatched scientific settings before process launch', async () => {
  const { b, work } = await bundle();
  const base = JSON.parse(await readFile(resolve('../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8'));
  const plan = { ...base, experiment_id: work.experimentId, configuration_hash: work.configurationHash,
    deadline_unix_seconds: Math.floor(Date.now() / 1000) + 60 };
  plan.execution_profile_hash = executionProfileHash(plan);
  const runtime: ScientificRuntime = { dotnetPath: process.execPath, workerDll: resolve('nonexistent-worker.dll'),
    workerDllSha256: `sha256:${'b'.repeat(64)}`, codeRevision: revision, workspaceRoot: resolve('../artifacts/step14b/unused-runtime-test'),
    timeoutSeconds: 10, imageDigest: `sha256:${'c'.repeat(64)}`, shared: { endpoint: 'http://127.0.0.1:1', partitionIndex: 0 },
    epoch: { canonicalPlan: serializeEpochWorkPlan(plan), wireHash: epochWorkPlanHash(plan), rootAdmissionId: 'root',
      launchToken: '11111111-1111-4111-8111-111111111111' } };
  assert.throws(() => executionHandler({ ...runtime, shared: undefined }), /epoch runtime/);
  assert.throws(() => executionHandler({ ...runtime, epoch: { ...runtime.epoch!, launchToken: 'invalid' } }), /epoch runtime/);
  const handler = executionHandler(runtime);
  const wrong = { ...b, settings: { ...b.settings, distinguished_bits: 4 } };
  await assert.rejects(handler(Buffer.from(JSON.stringify(wrong)), work, new AbortController().signal), /epoch scientific input/);
  const expired = { ...plan, deadline_unix_seconds: 1 };
  const expiredHandler = executionHandler({ ...runtime, epoch: { ...runtime.epoch!, canonicalPlan: serializeEpochWorkPlan(expired), wireHash: epochWorkPlanHash(expired) } });
  await assert.rejects(expiredHandler(Buffer.from(JSON.stringify(b)), work, new AbortController().signal), /epoch deadline/);
});
test('bounded process executes without shell and excludes AWS credentials', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'adaptive-rho-process-'));
  await runBoundedProcess({ executable: process.execPath, args: ['-e', 'if (Object.keys(process.env).some(k=>k.startsWith("AWS_"))) process.exit(9)'],
    cwd, signal: new AbortController().signal, timeoutMilliseconds: 5000 });
});
test('submission validates first and starts workflow only after atomic admission', async () => {
  const { b, work } = await bundle(); const events: string[] = [];
  const input = Buffer.from(JSON.stringify(b));
  const admission: Admission = { work, clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    month: '1970-01', deadline: 4000,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
      maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60, vcpu: 1, memoryGiB: 2,
      overheadMicroUsd: 100000, maximumMicroUsd: 1000000 },
    rates: { id: 'synthetic', validUntilEpochSeconds: 5000, cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } };
  let uncertain = false;
  const ledger = { async requireHealthyWatchdog() { events.push('health'); }, async register(_a: unknown, _n: number, prepared: any) {
    events.push('atomic-admission'); assert.equal(prepared.artifact.sha256, contentHash(input));
    if (uncertain) throw new Error('uncertain admission');
  } } as unknown as DurableAdmission;
  const artifacts = { async put() { events.push('immutable-put'); return { key: 'synthetic-key', versionId: 'v1', sha256: contentHash(input), bytes: input.length }; } };
  const sfn = { async send(command: any) { events.push('start'); assert.equal(command.constructor.name, 'StartExecutionCommand');
    return { executionArn: `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${work.experimentId}` }; } } as unknown as SFNClient;
  await submitExecution(admission, input, revision, 1000, ledger, artifacts, sfn);
  assert.deepEqual(events, ['health', 'immutable-put', 'atomic-admission', 'start']);
  events.length = 0; uncertain = true;
  await assert.rejects(submitExecution(admission, input, revision, 1000, ledger, artifacts, sfn), /uncertain/);
  assert.ok(!events.includes('start'));
  events.length = 0;
  await assert.rejects(submitExecution(admission, input, 'f'.repeat(40), 1000, ledger, artifacts, sfn));
  assert.equal(events.length, 0);
});
test('deadline kills a real process; cancellation and oversized output reject', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'adaptive-rho-process-'));
  await assert.rejects(runBoundedProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'],
    cwd, signal: new AbortController().signal, timeoutMilliseconds: 100 }));
  await assert.rejects(runBoundedProcess({ executable: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(100000))'],
    cwd, signal: new AbortController().signal, timeoutMilliseconds: 5000 }));
  const abort = new AbortController(); abort.abort();
  await assert.rejects(runBoundedProcess({ executable: process.execPath, args: [], cwd, signal: abort.signal, timeoutMilliseconds: 5000 }));
});
