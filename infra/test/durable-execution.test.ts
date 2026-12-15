import assert from 'node:assert/strict';
import test from 'node:test';
import { ECSClient } from '@aws-sdk/client-ecs';
import { BoundedLauncher, DurableAdmission, watchdogTick } from '../lib/durable-execution.js';
const account = '000000000000', cluster = `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`;
const taskArn = `arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/${'a'.repeat(32)}`;
const taskDefinitionArn = `arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:1`;
const token = '11111111-1111-4111-8111-111111111111';
function fixture() {
  const events: string[] = [], commands: any[] = [];
  const state = { envelope_hash: 'fixture-hash', cancelled: false, admission: { work: { experimentId: 'watchdog-test',
    configurationHash: `sha256:${'b'.repeat(64)}`, taskClass: 'execution' }, clusterArn: cluster, month: '1970-01', deadline: 4000,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'c'.repeat(64)}`,
      maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60, vcpu: 1, memoryGiB: 2,
      overheadMicroUsd: 100000, maximumMicroUsd: 1000000 },
    rates: { id: 'synthetic', validUntilEpochSeconds: 5000, cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } } };
  const slot = { status: 'RESERVED', reserved_at: 1000, envelope_hash: 'fixture-hash', task_arn: taskArn };
  const definition = { taskDefinitionArn, cpu: '1024', memory: '2048', networkMode: 'awsvpc',
    runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
    containerDefinitions: [{ name: 'worker', image: `example.invalid/repo@${state.admission.envelope.imageDigest}` }] };
  const task = { taskArn, lastStatus: 'RUNNING', createdAt: new Date(1000 * 1000), tags: [
    { key: 'ExperimentId', value: 'watchdog-test' }, { key: 'ConfigurationHash', value: state.admission.work.configurationHash },
    { key: 'EnvelopeHash', value: 'fixture-hash' }, { key: 'LaunchToken', value: token }] };
  const ledger = { async inspect() { return state; }, async slot() { return slot; }, async externallyCancelled() { return false; },
    async attach() { events.push('attach'); }, async releaseStopped() { events.push('release'); },
    async latch() { events.push('latch'); state.cancelled = true; }, async stopIntent() { events.push('intent'); return 1300; },
    async activeAdmissions() { return [state]; }, async recordHeartbeat() { events.push('healthy'); },
    async requireHealthyWatchdog() { events.push('health-check'); } } as unknown as DurableAdmission;
  const client = { async send(command: any) {
    commands.push(command); const name = command.constructor.name; events.push(name);
    if (name === 'DescribeTaskDefinitionCommand') return { taskDefinition: definition };
    if (name === 'RunTaskCommand') return { tasks: [{ taskArn }] };
    if (name === 'DescribeTasksCommand') return { tasks: [task] };
    if (name === 'ListTasksCommand') return { taskArns: [taskArn] };
    return {};
  } } as unknown as ECSClient;
  const launcher = new BoundedLauncher(client, ledger, { taskDefinitionArn, subnetIds: ['subnet-abc'], securityGroupId: 'sg-abc' });
  return { state, slot, definition, task, ledger, client, launcher, commands, events };
}
test('launcher requires reservation and immutable image, uses one stable bounded request', async () => {
  const f = fixture(); assert.equal(await f.launcher.launch('watchdog-test', token, 1000), taskArn);
  const cmd = f.commands.find(c => c.constructor.name === 'RunTaskCommand').input;
  assert.equal(cmd.count, 1); assert.equal(cmd.clientToken, token); assert.equal(cmd.overrides.containerOverrides[0].command, undefined);
  assert.equal(cmd.networkConfiguration.awsvpcConfiguration.assignPublicIp, 'ENABLED');
  f.definition.containerDefinitions[0].image = 'mutable:latest';
  const count = f.commands.length; await assert.rejects(f.launcher.launch('watchdog-test', token, 1001));
  assert.equal(f.commands.slice(count).some(c => c.constructor.name === 'RunTaskCommand'), false);
});
test('expired reservation and unconfirmed stop never launch or release', async () => {
  const f = fixture(); await assert.rejects(f.launcher.launch('watchdog-test', token, 1061));
  assert.equal(f.commands.length, 0); await assert.rejects(f.launcher.confirmStopped('watchdog-test', token));
  assert.ok(!f.events.includes('release')); f.task.lastStatus = 'STOPPED';
  await f.launcher.confirmStopped('watchdog-test', token); assert.ok(f.events.includes('release'));
});

test('legacy launcher refuses epoch slots before any ECS request', async () => {
  const f = fixture();
  Object.assign(f.slot, { version: '14B.epoch-slot.1', epoch_id: 'next-epoch' });
  await assert.rejects(f.launcher.launch('watchdog-test', token, 1000), /versioned launcher/);
  assert.equal(f.commands.length, 0);
});
test('reused reservation cannot launch while independent watchdog is unhealthy', async () => {
  const f = fixture();
  f.ledger.requireHealthyWatchdog = async () => { throw new Error('independent watchdog is not healthy'); };
  await assert.rejects(f.launcher.launch('watchdog-test', token, 1001), /watchdog is not healthy/);
  assert.equal(f.commands.some(c => c.constructor.name === 'RunTaskCommand'), false);
  assert.equal(f.events.includes('attach'), false);
});
test('watchdog latches admission and durable intent before stopping overdue tasks', async () => {
  const f = fixture(); const result = await watchdogTick(f.client, f.ledger, cluster, 1300);
  assert.deepEqual(result.stopRequested, [taskArn]);
  assert.ok(f.events.indexOf('latch') < f.events.indexOf('intent'));
  assert.ok(f.events.indexOf('intent') < f.events.indexOf('StopTaskCommand'));
  assert.ok(!f.events.includes('release'));
});
test('unknown orphan is stopped; exceeded grace is an error, not a successful shutdown', async () => {
  const f = fixture(); f.task.tags = [];
  assert.deepEqual((await watchdogTick(f.client, f.ledger, cluster, 1300)).stopRequested, [taskArn]);
  await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1500), /watchdog failures/);
});
test('watchdog follows every list page and rejects incomplete descriptions', async () => {
  const f = fixture(); let listCalls = 0;
  f.client.send = (async (command: any) => {
    if (command.constructor.name === 'ListTasksCommand') { listCalls++; return command.input.nextToken ? { taskArns: [taskArn] } : { nextToken: 'page-2' }; }
    return { failures: [{ reason: 'MISSING' }] };
  }) as any;
  await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1300)); assert.equal(listCalls, 4);
});

test('versioned slots and partial epoch tags never use legacy release', async () => {
  for (const marker of ['slot', 'tag']) {
    const f = fixture(); f.task.lastStatus = 'STOPPED';
    if (marker === 'slot') Object.assign(f.slot, { version: '14B.epoch-slot.1' });
    else f.task.tags.push({ key: 'EpochId', value: 'epoch-1' });
    await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1100), /watchdog failures/);
    assert.ok(!f.events.includes('release')); assert.ok(!f.events.includes('healthy'));
    const routed: string[] = [];
    await watchdogTick(f.client, f.ledger, cluster, 1100, async arn => { routed.push(arn); return 'STOPPED'; });
    assert.deepEqual(routed, [taskArn]); assert.ok(!f.events.includes('release'));
    assert.equal(f.events.filter(e => e === 'healthy').length, 1);
  }
});

test('mixed inventory continues after epoch failure but withholds heartbeat', async () => {
  const f = fixture(), other = taskArn.replace(/a{32}$/, 'b'.repeat(32));
  f.task.lastStatus = 'STOPPED';
  f.client.send = (async (command: any) => {
    if (command.constructor.name === 'ListTasksCommand') return { taskArns: [other, taskArn] };
    return { tasks: command.input.tasks[0] === other
      ? [{ ...f.task, taskArn: other, tags: [...f.task.tags, { key: 'EpochId', value: 'epoch-1' }] }]
      : [f.task] };
  }) as any;
  await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1100, async () => { throw new Error('lost reply'); }), /watchdog failures: 1/);
  assert.ok(f.events.includes('release')); assert.ok(!f.events.includes('healthy'));
});

test('mixed inventory reports epoch stop requests and records one heartbeat', async () => {
  const f = fixture(), other = taskArn.replace(/a{32}$/, 'b'.repeat(32));
  f.client.send = (async (command: any) => {
    if (command.constructor.name === 'ListTasksCommand') return { taskArns: [taskArn, other] };
    return { tasks: command.input.tasks[0] === other
      ? [{ ...f.task, taskArn: other, tags: [...f.task.tags, { key: 'WirePlanHash', value: 'fixture' }] }]
      : [f.task] };
  }) as any;
  assert.deepEqual(await watchdogTick(f.client, f.ledger, cluster, 1100, async () => 'STOP_REQUESTED'),
    { inspected: 2, stopRequested: [other] });
  assert.deepEqual(f.events, ['healthy']);
});

test('ambiguous tags and wrong returned ARN cannot produce healthy inventory', async () => {
  for (const malformed of ['tags', 'arn']) {
    const f = fixture();
    if (malformed === 'tags') f.task.tags.push(f.task.tags[0]);
    else f.task.taskArn = taskArn.replace(/a{32}$/, 'b'.repeat(32));
    await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1100), /watchdog failures/);
    assert.ok(!f.events.includes('healthy')); assert.ok(!f.events.includes('release'));
  }
});

test('repeated inventory pagination token fails without heartbeat', async () => {
  const f = fixture(); let calls = 0;
  f.client.send = (async () => { calls++; return { nextToken: 'same-page' }; }) as any;
  await assert.rejects(watchdogTick(f.client, f.ledger, cluster, 1100), /repeated watchdog inventory page/);
  assert.equal(calls, 2); assert.ok(!f.events.includes('healthy'));
});
