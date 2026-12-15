import assert from 'node:assert/strict';
import test from 'node:test';
import type { ECSClient, Task } from '@aws-sdk/client-ecs';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission, watchdogTick, type Admission } from '../lib/durable-execution.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { MEDIUM_CALIBRATION_STAGE_A, MEDIUM_STOP_CONTROL_DEADLINE_SECONDS,
  mediumCalibrationBinding, mediumCalibrationLedgerCondition } from '../lib/medium-calibration-admission.js';

const retryId = 'v2-medium-a-20261201000002-stop-control';
process.env.MEDIUM_STOP_CONTROL_RETRY = retryId;

const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
const definition = 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:9';
const time = 1796691600;
const instant = (offset: number) => new Date((time + offset) * 1000);
const hash = `sha256:${'f'.repeat(64)}`;
const admission: Admission = {
  work: { experimentId: retryId, configurationHash: hash, taskClass: 'execution' },
  clusterArn: cluster, deadline: time + 900, month: '2026-12',
  envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: hash,
    maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: MEDIUM_STOP_CONTROL_DEADLINE_SECONDS,
    stopGraceSeconds: 20, vcpu: 1, memoryGiB: 2, overheadMicroUsd: 75000, maximumMicroUsd: 100000 },
  rates: { id: 'reviewed-rates', validUntilEpochSeconds: time + 1200,
    cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 },
};

function watchdogFixture(experimentId = admission.work.experimentId, taskDeadlineSeconds = admission.envelope.taskDeadlineSeconds) {
  const ledgerState = { cancelled: false, envelope_hash: hash,
    admission: { ...admission, work: { ...admission.work, experimentId },
      envelope: { ...admission.envelope, taskDeadlineSeconds } },
    medium_calibration: { schemaVersion: MEDIUM_CALIBRATION_STAGE_A, taskDefinitionArn: definition } };
  const tasks = ['a', 'b'].map((digit, index): Task => {
    const token = `00000000-0000-4000-8000-00000000000${index}`;
    return { taskArn: cluster.replace(':cluster/', ':task/') + '/' + digit.repeat(32),
      clusterArn: cluster, taskDefinitionArn: definition, startedBy: token, createdAt: instant(0), lastStatus: 'PENDING',
      tags: [{ key: 'ExperimentId', value: experimentId }, { key: 'ConfigurationHash', value: hash },
        { key: 'EnvelopeHash', value: hash }, { key: 'LaunchToken', value: token }] };
  });
  const released: string[] = [];
  const stops: string[] = [];
  const intents = new Map<string, { requestedAt: number; runningControl: boolean }>();
  let uncertain = false;
  const ecs = { async send(command: any) {
    const args = command.input;
    switch (command.constructor.name) {
      case 'ListTasksCommand': return { taskArns: tasks.filter(task => (task.lastStatus === 'STOPPED') === (args.desiredStatus === 'STOPPED')).map(task => task.taskArn) };
      case 'DescribeTasksCommand': return { tasks: tasks.filter(task => args.tasks.includes(task.taskArn)) };
      case 'StopTaskCommand':
        assert(intents.has(args.task), 'must persist stop intent before StopTask');
        stops.push(args.task);
        if (uncertain) throw Error('uncertain StopTask');
        return {};
      default: throw Error('unexpected ECS command');
    }
  } } as unknown as ECSClient;
  const ledger = {
    async activeAdmissions() { return [ledgerState]; },
    async externallyCancelled() { return false; },
    async slot(_experimentId: string, token: string) {
      const task = tasks.find(candidate => candidate.startedBy === token)!;
      return { status: released.includes(task.taskArn!) ? 'STOPPED' : 'RESERVED', task_arn: task.taskArn, launch_requested_at: time };
    },
    async latch() { ledgerState.cancelled = true; },
    async claimMediumCalibrationStop(_experimentId: string, arn: string, requestedAt: number, runningControl: boolean) {
      const existing = intents.get(arn);
      if (existing) return { first: false, requestedAt: existing.requestedAt };
      intents.set(arn, { requestedAt, runningControl });
      return { first: true, requestedAt };
    },
    async attach() {},
    async releaseStopped(_experimentId: string, _token: string, arn: string) { released.push(arn); },
    async recordHeartbeat() {},
  } as unknown as DurableAdmission;
  return { tasks, stops, released, intents, ledgerState, tick: (offset: number) => watchdogTick(ecs, ledger, cluster, time + offset),
    loseStopReply: () => { uncertain = true; } };
}

test('retry leaves a 53-second cold start alone and stops each running worker after its own window', async () => {
  const { tasks, tick, stops, intents, ledgerState, released } = watchdogFixture();
  await tick(41);
  assert.equal(stops.length, 0);
  tasks[0].lastStatus = 'RUNNING';
  tasks[0].startedAt = instant(53);
  await tick(72);
  assert.equal(stops.length, 0);
  await tick(73);
  assert.deepEqual(stops, [tasks[0].taskArn]);
  assert.equal(intents.get(stops[0])?.runningControl, true);
  assert.equal(ledgerState.cancelled, false);
  assert.equal(released.length, 0);
  tasks[1].lastStatus = 'RUNNING';
  tasks[1].startedAt = instant(80);
  tasks[0].lastStatus = 'STOPPED';
  tasks[0].stopCode = 'UserInitiated';
  await tick(99);
  assert.equal(stops.length, 1);
  assert.deepEqual(released, [tasks[0].taskArn]);
  await tick(100);
  assert.deepEqual(stops, tasks.map(task => task.taskArn));
  assert.equal(intents.get(stops[1])?.runningControl, true);
  assert.equal(ledgerState.cancelled, false);
});

test('missing or too-late readiness triggers a hard stop, with no retry after an uncertain reply', async () => {
  const { tasks, tick, stops, intents, ledgerState, released, loseStopReply } = watchdogFixture();
  tasks[0].lastStatus = 'RUNNING'; // Missing startedAt is not a ready signal.
  tasks[1].lastStatus = 'RUNNING';
  tasks[1].startedAt = instant(91);
  await tick(89);
  assert.equal(stops.length, 0);
  loseStopReply();
  await assert.rejects(tick(92), /watchdog failures: 2/);
  assert.equal(ledgerState.cancelled, true);
  assert.deepEqual(stops, tasks.map(task => task.taskArn));
  assert([...intents.values()].every(intent => !intent.runningControl));
  await tick(93);
  assert.equal(stops.length, 2);
  assert.equal(released.length, 0);
  for (const task of tasks) { task.lastStatus = 'STOPPED'; task.stopCode = 'UserInitiated'; }
  await tick(95);
  await tick(96);
  assert.equal(released.length, 2);
});

test('late scheduled tick recognizes timely startup and the elapsed running window', async () => {
  const { tasks, tick, stops, intents, ledgerState } = watchdogFixture();
  for (const task of tasks) { task.lastStatus = 'RUNNING'; task.startedAt = instant(90); }
  await tick(169);
  assert.equal(stops.length, 2);
  assert([...intents.values()].every(intent => intent.runningControl));
  assert.equal(ledgerState.cancelled, false);
});

test('hard-stop intents cannot qualify as running-worker proof or be rewritten to do so', async () => {
  const rows = new Map();
  const doc = { async send(command: any) {
    const { Key, ExpressionAttributeValues } = command.input;
    if (command.constructor.name === 'GetCommand') return { Item: rows.get(Key.sk) };
    assert.equal(command.input.ConditionExpression, 'attribute_not_exists(requested_at)');
    assert(!rows.has(Key.sk));
    rows.set(Key.sk, { requested_at: ExpressionAttributeValues[':now'], running_control: ExpressionAttributeValues[':true'] });
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const ledger = new DurableAdmission(doc);
  assert((await ledger.claimMediumCalibrationStop(retryId, 'not-ready-task', time)).first);
  assert(!(await ledger.claimMediumCalibrationStop(retryId, 'not-ready-task', time + 1, true)).first);
  assert(!(await ledger.mediumStopRequested(retryId, 'not-ready-task', true)));
  assert((await ledger.claimMediumCalibrationStop(retryId, 'running-task', time, true)).first);
  assert(await ledger.mediumStopRequested(retryId, 'running-task', true));
});

test('retry reserves 81840 microUSD within the remaining cap and preserves the earlier 120-second control bound', () => {
  const estimate = estimateEnvelope(admission.envelope, admission.rates, time);
  assert.equal(estimate.billableSecondsPerStart, 190);
  assert.equal(estimate.reservedMicroUsd, 81840);
  assert.equal(400000 - (257960 + estimate.reservedMicroUsd), 60200);
  assert.equal(mediumCalibrationBinding(admission, definition, 190).taskDefinitionArn, definition);
  const historical = { ...admission, work: { ...admission.work, experimentId: 'v2-medium-a-20261201000001-stop-control' } };
  assert.throws(() => mediumCalibrationBinding(historical, definition, 190), /unreviewed/);
  assert.throws(() => mediumCalibrationBinding({ ...admission, envelope: { ...admission.envelope, taskDeadlineSeconds: 111 } }, definition, 190), /unreviewed/);
  assert.equal(mediumCalibrationLedgerCondition({ cap_micro_usd: 12744112, reserved_micro_usd: 12602072 }, estimate.reservedMicroUsd)
    .ExpressionAttributeValues[':amount'], 81840);
  assert.throws(() => mediumCalibrationLedgerCondition({ cap_micro_usd: 12744112, reserved_micro_usd: 12662273 }, estimate.reservedMicroUsd), /headroom/);
});
