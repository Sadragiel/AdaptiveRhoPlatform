import assert from 'node:assert/strict';
import test from 'node:test';
import { sendEpochTask } from '../lib/epoch-sender.js';
import { epochDispatchIntent } from '../lib/epoch-dispatch-intent.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { fixture } from './epoch-result-fixture.js';

function setup() {
  const e = fixture().expected, p = JSON.parse(e.canonicalPlan), events: string[] = [];
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const arn = cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32);
  const config = { taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    subnetIds: ['subnet-a'], securityGroupId: 'sg-a' };
  const envelope: any = { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: e.imageDigest,
    maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: 3000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const state: any = { cancelled: false, epoch_current: { campaign: p.campaign_id, wire_hash: e.wireHash },
    envelope_hash: estimateEnvelope(envelope, rates, 1000).envelopeHash,
    admission: { envelope, rates, deadline: 2000, month: '1970-01', clusterArn: cluster,
      work: { experimentId: 'root', configurationHash: 'sha256:' + 'f'.repeat(64), taskClass: 'execution' } } };
  const slot: any = { token: e.launchToken, status: 'RESERVED', reserved_at: 1000, envelope_hash: state.envelope_hash,
    version: '14B.epoch-slot.1', wire_plan_hash: e.wireHash, partition_index: 0, experiment_id: p.experiment_id, configuration_hash: p.configuration_hash };
  const input = { key: workKey({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' }) + '/objects/' + e.inputSha256.slice(7),
    sha256: e.inputSha256, bytes: 100, versionId: 'v1' };
  const canonical = epochDispatchIntent(e, input, state.admission, slot, config, 1000);
  const definition: any = { taskDefinitionArn: config.taskDefinitionArn, status: 'ACTIVE', cpu: '1024', memory: '2048',
    networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'],
    taskRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-worker',
    executionRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-image',
    runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
    containerDefinitions: [{ name: 'worker', essential: true, readonlyRootFilesystem: true, user: '65532:65532',
      image: 'example.invalid/image@' + e.imageDigest, entryPoint: ['node', '/app/worker.cjs'], command: ['--epoch-v1'] }] };
  const hash = contentHash(Buffer.from(JSON.stringify(definition)));
  const control = { clock: 1000, attempts: 1, lostClaim: false, lostRun: false, badResult: false, badTask: false, afterClaim: () => {} };
  let claimed = false, sent: any;
  const store: any = { inspectionExpectation: async () => e, inspectInput: async () => input,
    inspectDispatch: async () => ({ canonical, sha256: contentHash(Buffer.from(canonical)) }),
    claimDispatch: async () => { events.push('claim'); if (claimed) throw new Error('already claimed'); claimed = true;
      control.afterClaim(); if (control.lostClaim) throw new Error('lost claim'); },
    pinDispatch: async () => { events.push('gate'); if (state.cancelled) throw new Error('cancelled'); } };
  const ledger: any = { inspect: async () => state, slot: async () => slot, externallyCancelled: async () => false,
    attach: async () => { events.push('attach'); slot.task_arn = arn; } };
  const ecs: any = { config: { maxAttempts: async () => control.attempts }, send: async (c: any) => {
    events.push(c.constructor.name);
    if (c.constructor.name === 'DescribeTaskDefinitionCommand') return { taskDefinition: definition };
    if (c.constructor.name === 'RunTaskCommand') { sent = c.input; if (control.lostRun) throw new Error('lost response');
      return control.badResult ? { failures: [{ reason: 'synthetic' }] } : { tasks: [{ taskArn: arn }] }; }
    assert.equal(c.constructor.name, 'DescribeTasksCommand');
    return { tasks: [{ taskArn: arn, clusterArn: cluster, startedBy: e.launchToken, taskDefinitionArn: control.badTask ? 'foreign' : config.taskDefinitionArn,
      lastStatus: 'RUNNING', tags: sent.tags }] };
  } };
  return { control, state, events, definition, run: () => sendEpochTask(ecs, ledger, store, 'root', e.launchToken, config, hash, () => control.clock) };
}
test('sender verifies, claims, rechecks and sends once before independent attachment', async () => {
  const f = setup(); assert.equal((await f.run()).observedStatus, 'RUNNING');
  assert.deepEqual(f.events, ['DescribeTaskDefinitionCommand', 'claim', 'gate', 'RunTaskCommand', 'DescribeTasksCommand', 'attach']);
  await assert.rejects(f.run()); assert.equal(f.events.filter(x => x === 'RunTaskCommand').length, 1);
});
test('uncertain claim never sends; replay cannot acquire another attempt', async () => {
  const f = setup(); f.control.lostClaim = true;
  await assert.rejects(f.run(), /lost claim/); await assert.rejects(f.run(), /already claimed/);
  assert.ok(!f.events.includes('RunTaskCommand'));
});
test('lost send response and explicit ECS failure never retry or attach', async () => {
  for (const mode of ['lostRun', 'badResult'] as const) {
    const f = setup(); f.control[mode] = true;
    await assert.rejects(f.run(), /reconcile only/); await assert.rejects(f.run(), /already claimed/);
    assert.equal(f.events.filter(x => x === 'RunTaskCommand').length, 1); assert.ok(!f.events.includes('attach'));
  }
});
test('cancellation or elapsed reservation after claim prevents send', async () => {
  for (const cancel of [true, false]) {
    const f = setup(); f.control.afterClaim = () => { if (cancel) f.state.cancelled = true; else f.control.clock = 1061; };
    await assert.rejects(f.run()); assert.ok(!f.events.includes('RunTaskCommand'));
  }
});
test('wrong definition or retry-enabled SDK refuses before claim', async () => {
  for (const retry of [true, false]) {
    const f = setup(); if (retry) f.control.attempts = 3; else f.definition.memory = '4096';
    await assert.rejects(f.run()); assert.ok(!f.events.includes('claim')); assert.ok(!f.events.includes('RunTaskCommand'));
  }
});
test('RunTask response alone cannot authorize attachment', async () => {
  const f = setup(); f.control.badTask = true;
  await assert.rejects(f.run(), /provenance/);
  assert.ok(!f.events.includes('attach'));
  await assert.rejects(f.run(), /already claimed/);
  assert.equal(f.events.filter(x => x === 'RunTaskCommand').length, 1);
});
