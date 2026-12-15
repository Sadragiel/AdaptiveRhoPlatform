import assert from 'node:assert/strict';
import test from 'node:test';
import { ECSClient } from '@aws-sdk/client-ecs';
import { DurableAdmission } from '../lib/durable-execution.js';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { reconcileEpochTask } from '../lib/epoch-watchdog.js';
import { reconcileEpochAttachment } from '../lib/epoch-task-attachment.js';
import { fixture } from './epoch-result-fixture.js';

function setup() {
  const e = fixture().expected, p = JSON.parse(e.canonicalPlan);
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const arn = cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32), calls: string[] = [];
  const state: any = { cancelled: false, envelope_hash: 'envelope', epoch_current: { campaign: p.campaign_id, wire_hash: e.wireHash },
    admission: { clusterArn: cluster, work: { configurationHash: 'root-config' }, deadline: 2000,
      envelope: { imageDigest: e.imageDigest, taskDeadlineSeconds: 90, stopGraceSeconds: 30 } } };
  const slot: any = { version: '14B.epoch-slot.1', token: e.launchToken, status: 'RESERVED', envelope_hash: 'envelope',
    wire_plan_hash: e.wireHash, partition_index: 0, experiment_id: p.experiment_id, configuration_hash: p.configuration_hash };
  const request = { cluster, task_definition: 'definition', deadline: 1090 };
  const tags = { ExperimentId: 'root', LaunchToken: e.launchToken, ConfigurationHash: 'root-config', EnvelopeHash: 'envelope',
    EpochId: p.epoch_id, EpochExperimentId: p.experiment_id, EpochConfigurationHash: p.configuration_hash,
    WirePlanHash: e.wireHash, DispatchHash: 'dispatch' };
  const task: any = { taskArn: arn, clusterArn: cluster, startedBy: e.launchToken, taskDefinitionArn: 'definition',
    lastStatus: 'RUNNING', createdAt: new Date(1000 * 1000), tags: Object.entries(tags).map(([key, value]) => ({ key, value })) };
  const ecs = { async send(c: any) { if (c.constructor.name === 'DescribeTasksCommand') return { tasks: [task] };
    calls.push('stop'); return {}; } } as unknown as ECSClient;
  let external = false;
  const ledger = { async inspect(id: string) { assert.equal(id, 'root'); return state; }, async slot(id: string) { assert.equal(id, 'root'); return slot; },
    async externallyCancelled() { return external; }, async latch(id: string) { calls.push(`latch:${id}`); },
    async attach(id: string) { calls.push(`attach:${id}`); slot.task_arn = arn; },
    async releaseStopped(id: string) { calls.push(`release:${id}`); slot.status = 'STOPPED'; },
    async stopIntent(id: string) { calls.push(`intent:${id}`); return 1010; } } as unknown as DurableAdmission;
  const store = { async inspectionExpectation() { return e; }, async inspectDispatch() { return { canonical: JSON.stringify(request), sha256: 'dispatch' }; } } as unknown as EpochResultStore;
  return { task, state, slot, calls, ecs, ledger, store, e, arn, cluster,
    external: () => { external = true; }, run: (now = 1010) => reconcileEpochTask(ecs, ledger, store, cluster, arn, now) };
}
test('active epoch task remains running without accounting writes', async () => {
  const f = setup(); assert.equal(await f.run(), 'ACTIVE'); assert.deepEqual(f.calls, []);
});
test('STOPPED reconciles missing attachment and releases original root only once', async () => {
  const f = setup(); f.task.lastStatus = 'STOPPED';
  assert.equal(await f.run(), 'STOPPED'); assert.equal(await f.run(), 'STOPPED');
  assert.deepEqual(f.calls, ['attach:root', 'release:root']);
});
test('stale epoch is stopped without latching current root or releasing capacity', async () => {
  const f = setup(); f.state.epoch_current.wire_hash = 'new';
  assert.equal(await f.run(), 'STOP_REQUESTED'); assert.deepEqual(f.calls, ['intent:root', 'stop']);
});
test('external cancellation latches root before stop; exceeded grace reports failure', async () => {
  const f = setup(); f.external(); assert.equal(await f.run(), 'STOP_REQUESTED');
  assert.deepEqual(f.calls, ['latch:root', 'intent:root', 'stop']);
  await assert.rejects(f.run(1041), /grace exceeded/);
});
test('foreign definition, duplicate tags and mismatched attachment cannot release', async () => {
  const f = setup(); f.task.lastStatus = 'STOPPED'; f.task.taskDefinitionArn = 'other'; await assert.rejects(f.run());
  f.task.taskDefinitionArn = 'definition'; f.slot.task_arn = 'other'; await assert.rejects(f.run()); delete f.slot.task_arn;
  f.task.tags.push(f.task.tags[0]); await assert.rejects(f.run()); assert.deepEqual(f.calls, []);
});

function attachmentFixture() {
  const f = setup(), commands: any[] = [];
  f.ecs.send = (async (c: any) => {
    commands.push(c);
    if (c.constructor.name === 'ListTasksCommand') return { taskArns: [f.arn] };
    assert.equal(c.constructor.name, 'DescribeTasksCommand');
    return { tasks: [f.task] };
  }) as any;
  return { ...f, commands, attach: () => reconcileEpochAttachment(f.ecs, f.ledger, f.store, 'root', f.e.launchToken, 1010) };
}
test('attachment discovers exact task then replay uses attached ARN without launch or release', async () => {
  const f = attachmentFixture();
  assert.deepEqual(await f.attach(), { taskArn: f.arn, observedStatus: 'RUNNING' });
  await f.attach();
  assert.deepEqual(f.calls, ['attach:root']);
  assert.deepEqual(f.commands.map(c => c.constructor.name), ['ListTasksCommand', 'DescribeTasksCommand', 'DescribeTasksCommand']);
  assert.deepEqual(f.commands[0].input, { cluster: f.cluster, startedBy: f.e.launchToken, nextToken: undefined });
});
test('lost attachment reply reconciles committed identity without another write', async () => {
  const f = attachmentFixture(), attach = f.ledger.attach.bind(f.ledger);
  f.ledger.attach = async (...args) => { await attach(...args); throw new Error('lost attach reply'); };
  await assert.rejects(f.attach(), /lost attach/);
  await f.attach(); assert.deepEqual(f.calls, ['attach:root']);
});
test('absent, ambiguous and repeated-page observations cannot attach', async () => {
  for (const mode of ['absent', 'multiple', 'cycle']) {
    const f = attachmentFixture();
    f.ecs.send = (async () => mode === 'absent' ? {} : mode === 'multiple'
      ? { taskArns: [f.arn, f.arn.replace(/a{32}$/, 'b'.repeat(32))] } : { nextToken: 'same' }) as any;
    await assert.rejects(f.attach()); assert.deepEqual(f.calls, []);
  }
});
test('attachment follows pages but refuses foreign provenance', async () => {
  const f = attachmentFixture(); let pages = 0;
  f.ecs.send = (async (c: any) => {
    if (c.constructor.name === 'ListTasksCommand') { pages++; return c.input.nextToken ? { taskArns: [f.arn] } : { nextToken: 'next' }; }
    return { tasks: [{ ...f.task, startedBy: 'foreign' }] };
  }) as any;
  await assert.rejects(f.attach(), /provenance/); assert.equal(pages, 2); assert.deepEqual(f.calls, []);
});
test('attachment can record STOPPED identity but never releases or marks health', async () => {
  const f = attachmentFixture(); f.task.lastStatus = 'STOPPED';
  assert.equal((await f.attach()).observedStatus, 'STOPPED');
  assert.deepEqual(f.calls, ['attach:root']); assert.equal(f.slot.status, 'RESERVED');
});
