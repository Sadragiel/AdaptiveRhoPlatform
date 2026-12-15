import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, unlink, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeliveryInvocationIntent } from '../scripts/support/delivery-intent.js';
import { invokeDeliveryOnce } from '../scripts/support/delivery-invoke.js';
import { DeliveryProbePlan, probePlanHash } from '../lib/delivery-probe.js';
import { monitorDelivery, DeliverySnapshot } from '../scripts/support/delivery-monitor.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const plan: DeliveryProbePlan = { version: '14B.delivery.1', experimentId: 'step14b-delivery-20990101-local001',
  configurationHash: `sha256:${'a'.repeat(64)}`, imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 2000 };
async function isolated(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'adaptive-rho-intent-'));
  try { await fn(dir); } finally {
    // Exact files in this newly owned directory; never recursive deletion.
    for (const name of await readdir(dir)) await unlink(join(dir, name));
    await rmdir(dir);
  }
}
test('real filesystem intent survives fresh instance and allows only one concurrent claim', async () => isolated(async dir => {
  const initial = new DeliveryInvocationIntent(dir, plan); assert.equal(await initial.exists(), false);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => new DeliveryInvocationIntent(dir, plan).claim(1000)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(await new DeliveryInvocationIntent(dir, plan).exists(), true);
  await assert.rejects(initial.claim(1001), { code: 'EEXIST' });
}));
test('truncated intent is not treated as absence or overwritten', async () => isolated(async dir => {
  const intent = new DeliveryInvocationIntent(dir, plan);
  await writeFile(intent.path, '{', { flag: 'wx' });
  await assert.rejects(intent.exists(), /uncertain intent/);
  await assert.rejects(intent.claim(1000), { code: 'EEXIST' });
}));
test('same experiment with altered plan cannot reuse or reset intent', async () => isolated(async dir => {
  await new DeliveryInvocationIntent(dir, plan).claim(1000);
  const changed = new DeliveryInvocationIntent(dir, { ...plan, expiresAt: 2100 });
  await assert.rejects(changed.exists(), /uncertain intent/);
  await assert.rejects(changed.claim(1001), { code: 'EEXIST' });
}));
test('network invocation follows durable intent and contains no callback token', async () => isolated(async dir => {
  const intent = new DeliveryInvocationIntent(dir, plan); let calls = 0;
  assert.equal(await invokeDeliveryOnce(plan, intent, async r => {
    calls++; assert.equal(await intent.exists(), true); assert.deepEqual(JSON.parse(r.payload), { planHash: probePlanHash(plan) });
    assert.equal(r.logType, 'None'); return { statusCode: 200, payload: '{"status":"sent","acknowledged":3}' };
  }, () => 1000, probePlanHash(plan)), 'sent');
  await assert.rejects(invokeDeliveryOnce(plan, intent, async () => { calls++; throw new Error('must not invoke'); }, () => 1001, probePlanHash(plan)), { code: 'EEXIST' });
  assert.equal(calls, 1);
}));
test('lost invocation response leaves persistent guard for restart', async () => isolated(async dir => {
  const intent = new DeliveryInvocationIntent(dir, plan);
  await assert.rejects(invokeDeliveryOnce(plan, intent, async () => { throw new Error('response lost'); }, () => 1000, probePlanHash(plan)), /response lost/);
  assert.equal(await new DeliveryInvocationIntent(dir, plan).exists(), true);
}));
test('unapproved and expired invocations perform no filesystem claim or network call', async () => isolated(async dir => {
  const intent = new DeliveryInvocationIntent(dir, plan); let calls = 0;
  const invoke = async () => { calls++; return { statusCode: 200, payload: '{}' }; };
  await assert.rejects(invokeDeliveryOnce(plan, intent, invoke, () => 1000, 'wrong'), /not approved/);
  await assert.rejects(invokeDeliveryOnce(plan, intent, invoke, () => 2000, probePlanHash(plan)), /expired/);
  assert.equal(calls, 0); assert.equal(await intent.exists(), false);
}));

test('separate Node process reads the persisted intent', async () => isolated(async dir => {
  await new DeliveryInvocationIntent(dir, plan).claim(1000);
  const moduleUrl = pathToFileURL(resolve(__dirname, '../scripts/support/delivery-intent.ts')).href;
  const script = 'const m=await import(process.argv[1]); const C=m.DeliveryInvocationIntent??m.default?.DeliveryInvocationIntent; if(!await new C(process.argv[2],JSON.parse(process.argv[3])).exists())process.exit(2);';
  await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, moduleUrl, dir, JSON.stringify(plan)],
    { timeout: 15000, maxBuffer: 1024 });
}));

test('monitor composes with persistent invocation guard without double-claiming', async () => isolated(async dir => {
  const intent = new DeliveryInvocationIntent(dir, plan), hash = probePlanHash(plan);
  const ids = [1,2,3].map(n => `00000000-0000-0000-0000-00000000000${n}`);
  let calls = 0;
  const s: DeliverySnapshot = { status: 'RUNNING', starts: 2, active: 2, globalActive: 2, deadline: 1900,
    allTasksStopped: false, artifactVerified: false, reservationUnchanged: true, receipts: [], observedHashes: [], invocationIntentExists: false };
  const outcome = await monitorDelivery({
    async snapshot() { s.invocationIntentExists = await intent.exists(); return s; },
    async invoke() { await invokeDeliveryOnce(plan, intent, async () => {
      calls++; assert.equal(await intent.exists(), true); s.receipts = ids; s.probePlanHash = hash;
      return { statusCode: 200, payload: '{"status":"sent","acknowledged":3}' };
    }, () => 1000, hash); },
    async cleanup() { assert.fail('no cleanup expected'); },
    async sleep() { s.status = 'SUCCEEDED'; s.active = s.globalActive = 0; s.allTasksStopped = s.artifactVerified = true;
      s.observedHashes = ids.map(id => contentHash(Buffer.from(id))); }
  }, () => 1000, { expectedPlanHash: hash, resume: false, cleanupApproved: false });
  assert.equal(outcome, 'passed'); assert.equal(calls, 1);
}));
