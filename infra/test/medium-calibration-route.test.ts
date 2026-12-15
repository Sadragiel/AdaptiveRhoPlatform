import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import type { SFNClient } from '@aws-sdk/client-sfn';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import type { ArtifactReference } from '../lib/cloud-worker-transports.js';
import type { Admission, BoundedLauncher, DurableAdmission } from '../lib/durable-execution.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { submitExecution } from '../lib/execution-submission.js';
import { mediumInput, mediumPartitionResult, mediumUnit, readMediumPartitionResult } from '../lib/medium-calibration-route.js';

const expectedImage = `sha256:${'e'.repeat(64)}`;
const account = '000000000000';
const clusterArn = `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`;
const at = Date.parse('2026-12-08T12:00:00Z') / 1000;
const id = (control: boolean) => `v2-medium-a-20261201000001-${control ? 'stop-control' : 'calibration'}`;
const retryId = 'v2-medium-a-20261201000002-stop-control';
process.env.MEDIUM_STOP_CONTROL_RETRY = retryId;
const fixtureResult = async (experimentId: string, partition: number) => {
  const path = resolve('../artifacts/research-to-report/20261207-chapter4-local-v1/stage-a-medium', `${mediumUnit(partition)}-isolated-stage-a.json`);
  const result = JSON.parse(await readFile(path, 'utf8'));
  result.throughput.campaign_id = result.search.campaign_id = experimentId;
  return result;
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

test('stage A partition identities, exact counts, version-bound scope and independent scalar verification', async () => {
  const { input, work } = mediumInput(id(false), expectedImage);
  const left = await fixtureResult(work.experimentId, 0), right = await fixtureResult(work.experimentId, 1);
  const result = mediumPartitionResult(input, work, expectedImage, 1, encode(right));
  assert.equal(readMediumPartitionResult(result, work, expectedImage, 1).status, 'solved');
  assert.throws(() => readMediumPartitionResult(result, work, expectedImage, 0), /partition identity/);
  assert.throws(() => mediumPartitionResult(input, work, expectedImage, 1, encode(left)), /configuration mismatch/);
  right.search.discrete_log = (BigInt(right.search.discrete_log) + 1n).toString();
  assert.throws(() => mediumPartitionResult(input, work, expectedImage, 1, encode(right)), /equation failed/);
  left.throughput.transitions--;
  assert.throws(() => mediumPartitionResult(input, work, expectedImage, 0, encode(left)), /bounds/);
});

test('stage A submission validates exact input and starts only after atomic reservation ACK', async () => {
  const { input, work } = mediumInput(id(false), expectedImage);
  const taskDefinitionArn = `arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:8`;
  const admission: Admission = { work, clusterArn, month: '2026-12', deadline: at + 600,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: expectedImage, maxTaskStarts: 2,
      maxConcurrentTasks: 2, taskDeadlineSeconds: 160, stopGraceSeconds: 20, vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000,
      maximumMicroUsd: 300000 }, rates: { id: 'replay', validUntilEpochSeconds: at + 600, cpuMicroUsdPerSecond: 12,
      memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } };
  const events: string[] = [];
  let uncertain = true;
  const ledger = { async requireHealthyWatchdog() { events.push('watchdog'); }, async registerMediumCalibration() {
    events.push('transaction'); if (uncertain) throw Error('uncertain transaction');
  } } as unknown as DurableAdmission;
  const artifacts = { async put() { events.push('put'); return { key: 'fixture', sha256: contentHash(input), versionId: 'v1', bytes: input.length }; } };
  const sfn = { async send() { events.push('start'); return { executionArn: `arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-execution-smoke:${work.experimentId}` }; } } as unknown as SFNClient;
  const submit = (bytes: Uint8Array) => submitExecution(admission, bytes, 'a'.repeat(40), at, ledger, artifacts, sfn, { taskDefinitionArn });
  await assert.rejects(submit(Buffer.from('{}')), /exact input mismatch/);
  assert.deepEqual(events, []);
  await assert.rejects(submit(input), /uncertain transaction/);
  assert.deepEqual(events, ['watchdog','put','transaction']);
  uncertain = false; events.length = 0;
  await submit(input);
  assert.deepEqual(events, ['watchdog','put','transaction','start']);
});

for (const mode of ['calibration', 'legacy stop control', 'running stop control', 'rejected emergency stop'] as const) test(`${mode} checks stopped tasks and versioned partitions`, async () => {
  const control = mode !== 'calibration';
  const retry = mode === 'running stop control' || mode === 'rejected emergency stop';
  const { input, work } = mediumInput(retry ? retryId : id(control), expectedImage);
  const events: string[] = [];
  const records = new Map<string, Uint8Array>();
  const ref = (bytes: Uint8Array): ArtifactReference => {
    const sha256 = contentHash(bytes), key = `${workKey(work)}/objects/${sha256.slice(7)}`;
    records.set(key, bytes);
    return { key, sha256, versionId: 'v1', bytes: bytes.length };
  };
  const inputRef = ref(input), results = await Promise.all([0,1].map(async partition =>
    ref(mediumPartitionResult(input, work, expectedImage, partition, encode(await fixtureResult(work.experimentId, partition))))));
  const row = { launch0: 'one', launch1: 'two', configuration_hash: work.configurationHash, task_token: 'synthetic-token' };
  const doc = { async send(command: any) {
    const key = command.input.Key;
    if (command.constructor.name === 'TransactGetCommand') return { Responses: [
      { Item: { status: 'EXECUTION_QUEUED', configuration_hash: work.configurationHash } },
      { Item: { pk: `EXPERIMENT#${work.experimentId}`, sk: `INPUT#${workKey(work)}`, schema_version: '1.0.0',
        experiment_id: work.experimentId, task_class: work.taskClass, configuration_hash: work.configurationHash, artifact: inputRef } },
    ] };
    if (command.constructor.name === 'TransactWriteCommand') { events.push('completion'); return {}; }
    if (command.constructor.name === 'UpdateCommand') { events.push('delivered'); return {}; }
    if (key.pk.startsWith('CALLBACK#')) return { Item: row };
    if (key.sk.includes('#PARTITION#')) return { Item: { status: 'COMPLETE', result: results[Number(key.sk.at(-1))] } };
    return {};
  } } as unknown as DynamoDBDocumentClient;
  const state = { cancelled: control && !retry, medium_calibration: {}, active: 1, starts: 2, admission: { work, clusterArn,
    deadline: at + 600, envelope: { imageDigest: expectedImage } } };
  let closed = false;
  const ledger = { async inspect() { return state; }, async latch() { state.cancelled = true; }, async externallyCancelled() { return false; },
    async mediumStopRequested(_id: string, _arn: string, requireRunningControl: boolean) {
      assert.equal(requireRunningControl, retry);
      return mode !== 'rejected emergency stop';
    },
    async slot(_ignored: string, token: string) { return { status: token === 'one' || closed ? 'STOPPED' : 'RESERVED',
      task_arn: clusterArn.replace(':cluster/', ':task/') + '/' + (token === 'one' ? 'a' : 'b').repeat(32),
      ecs_stop_code: control ? 'UserInitiated' : 'EssentialContainerExited' }; } } as unknown as DurableAdmission;
  const callbacks = { async heartbeat() { events.push('heartbeat'); }, async complete() { events.push('callback'); },
    async fail() { events.push('failed'); } };
  const coordinator = new ExecutionCoordinator(doc, ledger, {} as BoundedLauncher, {
    async get(_work, reference) { assert.equal(reference.versionId, 'v1'); return records.get(reference.key)!; },
    async put(_work, bytes) { events.push('artifact'); return ref(bytes); },
  }, callbacks, {} as SFNClient);
  assert.equal(await coordinator.tick(work.experimentId, at + 1), 'pending');
  assert.deepEqual(events, ['heartbeat']);
  closed = true; state.active = 0;
  if (mode === 'rejected emergency stop') {
    assert.equal(await coordinator.tick(work.experimentId, at + 2), 'failed');
    assert.deepEqual(events, ['heartbeat','failed','delivered']);
  } else {
    assert.equal(await coordinator.tick(work.experimentId, at + 2), 'complete');
    assert.deepEqual(events, ['heartbeat','artifact','completion','callback','delivered']);
  }
});
