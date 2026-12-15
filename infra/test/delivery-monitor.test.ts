import assert from 'node:assert/strict';
import test from 'node:test';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { DeliverySnapshot, deliveryEvidence, monitorDelivery, successfulDeliveryHashes, collectDeliveryReceipts } from '../scripts/support/delivery-monitor.js';
const hash = `sha256:${'a'.repeat(64)}`;
const ids = [1, 2, 3].map(n => `00000000-0000-0000-0000-00000000000${n}`);
const hashes = ids.map(id => contentHash(Buffer.from(id)));
const options = { expectedPlanHash: hash, resume: false, cleanupApproved: false };
function fixture() {
  const s: DeliverySnapshot = { status: 'RUNNING', deadline: 1900, starts: 2, active: 2,
    globalActive: 2, allTasksStopped: false, artifactVerified: false, reservationUnchanged: true,
    receipts: [], observedHashes: [], invocationIntentExists: false };
  let claims = 0, invokes = 0, cleanups = 0, sleeps = 0;
  const p = { async snapshot() { return s; }, async claimInvocation() { claims++; s.invocationIntentExists = true; },
    async invoke() { invokes++; s.receipts = ids; s.probePlanHash = hash; },
    async cleanup() { cleanups++; }, async sleep() { sleeps++; } };
  const close = () => { s.status = 'SUCCEEDED'; s.active = 0; s.globalActive = 0; s.allTasksStopped = true; s.artifactVerified = true; };
  return { s, p, close, counts: () => ({ claims, invokes, cleanups, sleeps }) };
}
test('workflow success waits for all three delivered-message receipts', async () => {
  const f = fixture(); let tick = 0;
  f.p.sleep = async () => { tick++; f.close(); f.s.observedHashes = hashes.slice(0, tick); };
  assert.equal(await monitorDelivery(f.p, () => 1000 + tick, options), 'passed');
  assert.equal(tick, 3); assert.equal(f.counts().invokes, 1);
});
test('receipt proof rejects wrong plan, duplicate IDs and partial correlation', () => {
  const f = fixture(); f.s.probePlanHash = hash; f.s.receipts = ids; f.s.observedHashes = hashes;
  assert.equal(deliveryEvidence(f.s, hash), true);
  assert.equal(deliveryEvidence(f.s, `sha256:${'b'.repeat(64)}`), false);
  f.s.receipts = [ids[0], ids[0], ids[2]]; assert.equal(deliveryEvidence(f.s, hash), false);
  f.s.receipts = ids; f.s.observedHashes = hashes.slice(0, 2); assert.equal(deliveryEvidence(f.s, hash), false);
});
test('resume and durable intent never reinvoke the helper', async () => {
  for (const resume of [true, false]) {
    const f = fixture(); f.s.invocationIntentExists = !resume;
    f.p.sleep = async () => { f.close(); f.s.receipts = ids; f.s.probePlanHash = hash; f.s.observedHashes = hashes; };
    assert.equal(await monitorDelivery(f.p, () => 1000, { ...options, resume }), 'passed');
    assert.equal(f.counts().claims, 0); assert.equal(f.counts().invokes, 0);
  }
});
test('lost invocation or claim response stops without retry or cleanup', async () => {
  for (const phase of ['claim', 'invoke']) {
    const f = fixture(); f.p.invoke = async () => { throw new Error(`${phase} response lost`); };
    await assert.rejects(monitorDelivery(f.p, () => 1000, options), /response lost/);
    assert.equal(f.counts().sleeps, 0); assert.equal(f.counts().cleanups, 0);
  }
});
test('unapproved cleanup is refused; approved cleanup occurs at most once', async () => {
  const f = fixture(); await assert.rejects(monitorDelivery(f.p, () => 1900, options), /cleanup approval/);
  assert.equal(f.counts().cleanups, 0);
  const g = fixture(); let tick = 0;
  g.p.sleep = async () => { if (++tick === 3) { g.s.status = 'TIMED_OUT'; g.s.active = g.s.globalActive = 0; g.s.allTasksStopped = true; } };
  assert.equal(await monitorDelivery(g.p, () => 1900, { ...options, cleanupApproved: true }), 'failed');
  assert.equal(g.counts().cleanups, 1); assert.equal(g.counts().invokes, 0);
});
test('missing proof is inconclusive after deadline; running resources are not success', async () => {
  const f = fixture(); f.close();
  assert.equal(await monitorDelivery(f.p, () => 2081, options), 'inconclusive');
  const g = fixture(); await assert.rejects(monitorDelivery(g.p, () => 2081, options), /closure unconfirmed/);
});
test('reservation drift and extra task start fail closed before invocation', async () => {
  for (const change of [(s: DeliverySnapshot) => { s.starts = 3; }, (s: DeliverySnapshot) => { s.reservationUnchanged = false; }]) {
    const f = fixture(); change(f.s);
    await assert.rejects(monitorDelivery(f.p, () => 1000, options), /safety invariant/); assert.equal(f.counts().invokes, 0);
  }
});
test('receipt parser accepts only safe successful delivery schema', () => {
  const row = { event: 'coordinator_delivery', schema_version: '1.0.0', message_id_sha256: hashes[0], receive_count: 2, outcome: 'pending' };
  const lines = [JSON.stringify(row), JSON.stringify(row), 'broken', 'null',
    JSON.stringify({ ...row, task_token: 'secret' }), JSON.stringify({ ...row, outcome: 'retry', message_id_sha256: hashes[1] }),
    JSON.stringify({ ...row, receive_count: null, message_id_sha256: hashes[2] })];
  assert.deepEqual(successfulDeliveryHashes(lines), [hashes[0]]);
});

test('Lambda text prefix is accepted, arbitrary embedded JSON is not', () => {
  const body = JSON.stringify({ event: 'coordinator_delivery', schema_version: '1.0.0', message_id_sha256: hashes[0], receive_count: 1, outcome: 'complete' });
  assert.deepEqual(successfulDeliveryHashes([`2026-09-11T18:00:00.000Z\t${ids[0]}\tINFO\t${body}\n`]), [hashes[0]]);
  assert.deepEqual(successfulDeliveryHashes([`untrusted-prefix ${body}`]), []);
});

test('log collection is exact-group, time-scoped, paginated and exposes only hashes', async () => {
  let calls = 0;
  const body = JSON.stringify({ event: 'coordinator_delivery', schema_version: '1.0.0', message_id_sha256: hashes[0], receive_count: 1, outcome: 'complete' });
  const found = await collectDeliveryReceipts(async request => {
    assert.equal(request.logGroupName, '/adaptive-rho/dev/execution-coordinator');
    assert.equal(request.filterPattern, 'coordinator_delivery'); calls++;
    return calls === 1 ? { events: [], nextToken: 'page2' } : { events: [{ message: body, timestamp: 1001 }, { message: 'secret', timestamp: 5000 }] };
  }, 1000, 2000);
  assert.deepEqual(found, [hashes[0]]); assert.equal(calls, 2);
});

test('log access failure and repeated pagination token fail without partial success', async () => {
  let calls = 0;
  await assert.rejects(collectDeliveryReceipts(async () => { calls++; throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' }); }, 1000, 2000), { name: 'AccessDeniedException' });
  assert.equal(calls, 1);
  await assert.rejects(collectDeliveryReceipts(async () => ({ events: [], nextToken: 'same' }), 1000, 2000), /did not advance/);
});
