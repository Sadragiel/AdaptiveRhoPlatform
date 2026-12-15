import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { parseScientificExecutionReportV2 } from '../lib/scientific-execution-report-v2.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';

const id = 'v2-report', hash = `sha256:${'a'.repeat(64)}`, attempt = 'worker-0';
const arn = 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + '1'.repeat(32);
const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id,
  configuration_hash: hash, callback_token_hash: hash,
  dependencies: scientificStagesV2.slice(0, 4).map(stage => ({ stage, experiment_id: id,
    configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage)}/manifest.json`, version_id: 'v1', sha256: hash })) });
const pointer = { key: `${scientificWorkKeyV2(id, hash, 'execution')}/objects/${hash.slice(7)}`,
  version_id: 'immutable-v1', sha256: hash, bytes: 100 };
function fixture() {
  const rows = new Map<string, any>(), writes: any[] = [];
  let lost = false, now = 100, claim = hash;
  const state: any = { revision: 4, digest: hash, state: { deadline: 1000, cancelled: false,
    attempts: [{ id: attempt, stage: 'execution', taskArn: arn, stopped: false }] } };
  const client: any = { config: { maxAttempts: async () => 1 }, async send(c: any) {
    if (c.constructor.name === 'GetCommand') return { Item: rows.get(c.input.Key.sk) };
    writes.push(c.input.TransactItems);
    const put = c.input.TransactItems.find((x: any) => x.Put).Put;
    if (rows.has(put.Item.sk)) throw new Error('conditional conflict');
    rows.set(put.Item.sk, structuredClone(put.Item));
    if (lost) throw new Error('lost committed response');
    return {};
  } };
  const store = new ScientificCampaignStoreV2(client, 'local', () => now);
  store.inspect = async () => state;
  store.inspectWorkerClaim = async (_b, _s, _a, taskArn) => {
    if (taskArn !== arn || !claim) throw new Error('claim mismatch'); return { digest: claim };
  };
  return { store, state, rows, writes, client, lose: () => { lost = true; },
    expire: () => { now = 1000; }, changeClaim: () => { claim = `sha256:${'b'.repeat(64)}`; },
    missingClaim: () => { claim = ''; } };
}
test('report reference is bounded, immutable and confined to execution content-addressed namespace', () => {
  assert.deepEqual(parseScientificExecutionReportV2(pointer, id, hash), pointer);
  for (const override of [{ key: pointer.key.replace(id, 'v2-foreign') }, { key: pointer.key.replace('/objects/', '/other/') },
    { key: pointer.key + '/..' }, { version_id: 'null' }, { version_id: '' }, { version_id: 'bad\n' },
    { sha256: 'bad' }, { bytes: 0 }, { bytes: 100000001 }, { bytes: 1.1 }, { extra: true }])
    assert.throws(() => parseScientificExecutionReportV2({ ...pointer, ...override }, id, hash));
});
test('handoff fences campaign and claim; writes only own insert-once RESULT, without acceptance', async () => {
  const f = fixture(); await f.store.recordExecutionReport(body, attempt, arn, pointer);
  const tx = f.writes[0]; assert.equal(tx.length, 3);
  assert.equal(tx[0].ConditionCheck.ExpressionAttributeValues[':r'], 4);
  assert.equal(tx[1].ConditionCheck.Key.sk, attempt);
  assert.equal(tx[1].ConditionCheck.ExpressionAttributeValues[':d'], hash);
  assert.equal(tx[2].Put.Item.pk, `SCIENTIFIC_WORKER_CLAIM#${id}#execution`);
  assert.equal(tx[2].Put.Item.sk, `RESULT#${attempt}`);
  assert.equal(tx[2].Put.ConditionExpression, 'attribute_not_exists(pk)');
  f.state.state.attempts[0].stopped = true;
  assert.deepEqual((await f.store.inspectExecutionReport(body, attempt, arn)).report, pointer);
  assert.equal(f.writes.length, 1);
});
test('cancelled, stopped, expired, foreign and unclaimed attempts cannot publish', async () => {
  for (const kind of ['cancelled', 'stopped', 'expired', 'foreign', 'unclaimed']) {
    const f = fixture();
    if (kind === 'cancelled') f.state.state.cancelled = true;
    if (kind === 'stopped') f.state.state.attempts[0].stopped = true;
    if (kind === 'expired') f.expire();
    if (kind === 'foreign') f.state.state.attempts[0].taskArn = 'foreign';
    if (kind === 'unclaimed') f.missingClaim();
    await assert.rejects(f.store.recordExecutionReport(body, attempt, arn, pointer));
    assert.equal(f.writes.length, 0);
  }
});
test('uncertain committed response reconciles read-only; overwrite and mutation retries are refused', async () => {
  const f = fixture(); f.lose();
  await assert.rejects(f.store.recordExecutionReport(body, attempt, arn, pointer), /lost/);
  assert.deepEqual((await f.store.inspectExecutionReport(body, attempt, arn)).report, pointer);
  assert.equal(f.writes.length, 1);
  await assert.rejects(f.store.recordExecutionReport(body, attempt, arn, { ...pointer, version_id: 'other' }), /conditional/);
  assert.deepEqual((await f.store.inspectExecutionReport(body, attempt, arn)).report, pointer);
  const g = fixture(); g.client.config.maxAttempts = async () => 2;
  await assert.rejects(g.store.recordExecutionReport(body, attempt, arn, pointer), /retries/);
  assert.equal(g.writes.length, 0);
});
test('absent, tampered and different-claim reports fail closed', async () => {
  const f = fixture(); await assert.rejects(f.store.inspectExecutionReport(body, attempt, arn), /absent/);
  await f.store.recordExecutionReport(body, attempt, arn, pointer);
  f.changeClaim(); await assert.rejects(f.store.inspectExecutionReport(body, attempt, arn), /claim mismatch/);
  const row = f.rows.get(`RESULT#${attempt}`); row.canonical += ' ';
  await assert.rejects(f.store.inspectExecutionReport(body, attempt, arn), /corrupt/);
  row.digest = contentHash(Buffer.from(row.canonical));
  await assert.rejects(f.store.inspectExecutionReport(body, attempt, arn), /claim mismatch/);
});
