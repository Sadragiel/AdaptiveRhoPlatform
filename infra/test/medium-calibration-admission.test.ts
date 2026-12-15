import assert from 'node:assert/strict';
import test from 'node:test';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { ECSClient, Task } from '@aws-sdk/client-ecs';
import { DynamoDBDocumentClient, GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { workKey } from '../lib/cloud-worker-contract.js';
import { BoundedLauncher, DurableAdmission, watchdogTick, type Admission } from '../lib/durable-execution.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { mediumCalibrationAdmissionStatement, mediumCalibrationLedgerCondition, mediumStopControlIds } from '../lib/medium-calibration-admission.js';

const account = '000000000000';
const month = '2026-12';
const now = Date.parse('2026-12-08T12:00:00Z') / 1000;
const cluster = `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`;
const taskDefinitionArn = `arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:8`;
const table = 'adaptive-rho-dev-control-metadata';
const reservationKey = { pk: `MONTH#${month}`, sk: 'EXECUTION_RESERVATIONS' };
const initialReserved = 12_344_112;
const cap = 12_744_112;
const ids = ['v2-medium-a-20261201000001-calibration', 'v2-medium-a-20261201000001-stop-control'];

test('stop-control exceptions require distinct exact identities from configuration', () => {
  const retry = 'v2-medium-a-20261201000002-stop-control';
  const witness = 'v2-medium-a-20261201000003-stop-control';
  assert.deepEqual(mediumStopControlIds({}), { retry: undefined, witness: undefined });
  assert.deepEqual(mediumStopControlIds({ MEDIUM_STOP_CONTROL_RETRY: retry, MEDIUM_STOP_CONTROL_WITNESS: witness }), { retry, witness });
  assert.throws(() => mediumStopControlIds({ MEDIUM_STOP_CONTROL_RETRY: retry + '\n' }), /invalid configured/);
  assert.throws(() => mediumStopControlIds({ MEDIUM_STOP_CONTROL_RETRY: retry, MEDIUM_STOP_CONTROL_WITNESS: retry }), /distinct/);
});

function fixture(id = ids[0], taskDeadlineSeconds = 60) {
  const hash = `sha256:${'1'.repeat(64)}`;
  const work: Admission['work'] = { experimentId: id, configurationHash: hash, taskClass: 'execution' };
  const admission: Admission = { work, clusterArn: cluster, month, deadline: now + 600,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: hash,
      maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds, stopGraceSeconds: 20,
      vcpu: 1, memoryGiB: 2, overheadMicroUsd: 70_000, maximumMicroUsd: id.endsWith('-calibration') ? 300_000 : 100_000 },
    rates: { id: 'local-test', validUntilEpochSeconds: now + 600, cpuMicroUsdPerSecond: 12,
      memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } };
  return { admission, prepared: { taskDefinitionArn,
    artifact: { key: `${workKey(work)}/objects/${hash.slice(7)}`, sha256: hash, bytes: 128, versionId: 'local-fixture' },
    workflowArn: `arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-execution-smoke:${id}` } };
}

test('stage A policy isolates exact unit, month, transaction, table, region and actions', () => {
  const admission = mediumCalibrationAdmissionStatement(account, month, ids[0]);
  const control = mediumCalibrationAdmissionStatement(account, month, ids[1]);
  assert.notEqual(admission.Sid, control.Sid);
  assert.equal(admission.Resource, `arn:aws:dynamodb:us-east-1:${account}:table/${table}`);
  assert.deepEqual(admission.Action, ['dynamodb:PutItem', 'dynamodb:UpdateItem']);
  const allowed = admission.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'];
  assert.deepEqual(allowed, [reservationKey.pk, `ADMISSION#${ids[0]}`, `EXPERIMENT#${ids[0]}`]);
  assert.deepEqual(admission.Condition.Null, { 'dynamodb:LeadingKeys': 'false' });
  const model = (keys: string[], operation?: string, region = 'us-east-1') => keys.length > 0
    && keys.every(key => allowed.includes(key))
    && operation === admission.Condition.StringEquals['dynamodb:EnclosingOperation']
    && region === admission.Condition.StringEquals['aws:RequestedRegion'];
  assert.equal(model(allowed, 'TransactWriteItems'), true);
  assert.equal(model(allowed), false);
  assert.equal(model(allowed, 'BatchWriteItem'), false);
  assert.equal(model([], 'TransactWriteItems'), false);
  assert.equal(model([...allowed, `ADMISSION#${ids[1]}`], 'TransactWriteItems'), false);
  assert.equal(model(['MONTH#2027-01'], 'TransactWriteItems'), false);
  assert.equal(model(allowed, 'TransactWriteItems', 'us-west-2'), false);
  assert.throws(() => mediumCalibrationAdmissionStatement(account, '2027-01', ids[0]));
  assert.throws(() => mediumCalibrationAdmissionStatement(account, month, 'historical'));
});

test('ledger condition binds the observed cap and protects headroom and cumulative history', () => {
  assert.deepEqual(mediumCalibrationLedgerCondition({ cap_micro_usd: cap, reserved_micro_usd: initialReserved }, 400_000), {
    ConditionExpression: 'cap_micro_usd = :cap AND reserved_micro_usd BETWEEN :observed AND :remaining',
    ExpressionAttributeValues: { ':cap': cap, ':observed': initialReserved, ':remaining': initialReserved, ':amount': 400_000 },
  });
  assert.throws(() => mediumCalibrationLedgerCondition({ reserved_micro_usd: initialReserved }, 1), /explicit monthly/);
  assert.throws(() => mediumCalibrationLedgerCondition({ cap_micro_usd: cap, reserved_micro_usd: cap }, 1), /headroom/);
  assert.throws(() => mediumCalibrationLedgerCondition({ cap_micro_usd: cap, reserved_micro_usd: -1 }, 1), /headroom/);
});

const endpoint = process.env.STAGE_A_DYNAMODB_LOCAL;
test('DynamoDB Local admission race, cap drift and verified ECS stop', { skip: !endpoint }, async () => {
  assert.match(endpoint!, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/);
  const client = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'LocalOnly', secretAccessKey: 'LocalOnly' } });
  const doc = DynamoDBDocumentClient.from(client);
  const read = async (Key: {pk: string; sk: string}) => (await doc.send(new GetCommand({ TableName: table, Key, ConsistentRead: true }))).Item;
  const write = (Item: Record<string, unknown>) => doc.send(new PutCommand({ TableName: table, Item }));
  const ledger = new DurableAdmission(doc);
  const headroom = (value: number) => write({ ...reservationKey, cap_micro_usd: value, reserved_micro_usd: initialReserved });
  try {
    await client.send(new CreateTableCommand({ TableName: table,
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }], BillingMode: 'PAY_PER_REQUEST' }));
    const a = fixture(), b = fixture(ids[1], 40);
    const amount = estimateEnvelope(a.admission.envelope, a.admission.rates, now).reservedMicroUsd;
    await headroom(initialReserved);
    await assert.rejects(ledger.registerMediumCalibration(a.admission, now, a.prepared), /headroom/);
    await assert.rejects(ledger.register(a.admission, now, a.prepared), /requires explicit admission/);
    assert.equal(await read({ pk: `ADMISSION#${ids[0]}`, sk: 'STATE' }), undefined);

    await headroom(cap);
    const capDrift = new DurableAdmission({ async send(command: GetCommand | TransactWriteCommand) {
      if (command instanceof TransactWriteCommand) return doc.send(command);
      const observed = await doc.send(command);
      await doc.send(new UpdateCommand({ TableName: table, Key: reservationKey,
        UpdateExpression: 'SET cap_micro_usd = :cap', ExpressionAttributeValues: { ':cap': cap + 1 } }));
      return observed;
    } } as unknown as DynamoDBDocumentClient);
    await assert.rejects(capDrift.registerMediumCalibration(a.admission, now, a.prepared), { name: 'TransactionCanceledException' });
    assert.equal((await read(reservationKey))?.reserved_micro_usd, initialReserved);
    assert.equal(await read({ pk: `EXPERIMENT#${ids[0]}`, sk: 'METADATA' }), undefined);

    await headroom(initialReserved + amount);
    const registrations = await Promise.allSettled([
      ledger.registerMediumCalibration(a.admission, now, a.prepared), ledger.registerMediumCalibration(b.admission, now, b.prepared),
    ]);
    assert.equal(registrations.filter(result => result.status === 'fulfilled').length, 1);
    const winner = registrations[0].status === 'fulfilled' ? a : b;
    const id = winner.admission.work.experimentId;
    const winnerAmount = estimateEnvelope(winner.admission.envelope, winner.admission.rates, now).reservedMicroUsd;
    assert.equal((await read(reservationKey))?.reserved_micro_usd, initialReserved + winnerAmount);
    assert.equal((await read(reservationKey))?.cap_micro_usd, initialReserved + amount);
    assert.ok(await read({ pk: `EXPERIMENT#${id}`, sk: `INPUT#${workKey(winner.admission.work)}` }));
    const loserId = ids.find(candidate => candidate !== id)!;
    assert.equal(await read({ pk: `EXPERIMENT#${loserId}`, sk: 'METADATA' }), undefined);
    await assert.rejects(ledger.registerMediumCalibration(winner.admission, now, winner.prepared));
    assert.equal((await read(reservationKey))?.reserved_micro_usd, initialReserved + winnerAmount);

    const state = await ledger.inspect(id);
    const token = '11111111-1111-4111-8111-111111111111';
    const taskArn = cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32);
    const task: Task = { taskArn, clusterArn: cluster, taskDefinitionArn, startedBy: token, lastStatus: 'PENDING',
      createdAt: new Date(now * 1000), tags: [{ key: 'ExperimentId', value: id },
        { key: 'ConfigurationHash', value: winner.admission.work.configurationHash },
        { key: 'EnvelopeHash', value: state.envelope_hash }, { key: 'LaunchToken', value: token }] };
    let starts = 0, stops = 0, stopTimeout = 60, missingObservation = false;
    const ecs = { async send(command: any) {
      switch (command.constructor.name) {
        case 'DescribeTaskDefinitionCommand': return { taskDefinition: { taskDefinitionArn, cpu: '1024', memory: '2048',
          networkMode: 'awsvpc', runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
          containerDefinitions: [{ name: 'worker', image: `example.invalid/image@${winner.admission.envelope.imageDigest}`, stopTimeout }] } };
        case 'RunTaskCommand': starts++; throw new Error('uncertain RunTask reply');
        case 'ListTasksCommand': return { taskArns: [taskArn] };
        case 'DescribeTasksCommand': return missingObservation ? { failures: [{ reason: 'MISSING' }] } : { tasks: [task] };
        case 'StopTaskCommand': {
          stops++;
          assert.equal((await ledger.inspect(id)).cancelled, true);
          assert.ok(await read({ pk: `ADMISSION#${id}`, sk: `STOP#${taskArn}` }));
          throw new Error('uncertain StopTask reply');
        }
        default: throw new Error('unexpected ECS command');
      }
    } } as unknown as ECSClient;
    await ledger.recordHeartbeat(now);
    const launcher = new BoundedLauncher(ecs, ledger, { taskDefinitionArn, subnetIds: ['subnet-abc'], securityGroupId: 'sg-abc' });
    await ledger.reserve(id, token, now);
    await assert.rejects(launcher.launch(id, token, now), /ECS stop timeout mismatch/);
    assert.equal((await ledger.slot(id, token)).launch_requested_at, undefined);
    stopTimeout = 20;
    await assert.rejects(launcher.launch(id, token, now), /uncertain RunTask/);
    await assert.rejects(launcher.launch(id, token, now), /durable intent/);
    assert.equal(starts, 1);
    assert.equal((await ledger.slot(id, token)).task_arn, undefined);
    const due = now + winner.admission.envelope.taskDeadlineSeconds;
    await assert.rejects(watchdogTick(ecs, ledger, cluster, due), /watchdog failures/);
    await watchdogTick(ecs, ledger, cluster, due + 1);
    assert.equal(stops, 1);
    assert.equal((await read({ pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' }))?.active, 1);
    missingObservation = true;
    await assert.rejects(watchdogTick(ecs, ledger, cluster, due + 2), /watchdog failures/);
    missingObservation = false;
    task.lastStatus = 'STOPPED';
    task.taskDefinitionArn = taskDefinitionArn.replace(/:8$/, ':9');
    await assert.rejects(watchdogTick(ecs, ledger, cluster, due + 3), /watchdog failures/);
    assert.equal((await ledger.inspect(id)).active, 1);
    task.taskDefinitionArn = taskDefinitionArn;
    await watchdogTick(ecs, ledger, cluster, due + 4);
    await watchdogTick(ecs, ledger, cluster, due + 5);
    assert.equal((await ledger.slot(id, token)).status, 'STOPPED');
    assert.equal((await read({ pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' }))?.active, 0);
    assert.equal((await ledger.inspect(id)).active, 0);
    assert.equal((await read(reservationKey))?.reserved_micro_usd, initialReserved + winnerAmount);
    await assert.rejects(ledger.claimMediumCalibrationLaunch(id, token, state.envelope_hash, due + 6), { name: 'TransactionCanceledException' });
  } finally { client.destroy(); }
});
