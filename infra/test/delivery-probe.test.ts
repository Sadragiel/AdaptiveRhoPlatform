import assert from 'node:assert/strict';
import test from 'node:test';
import { DeliveryProbePlan, runDeliveryProbe, probePlanHash, ProbePorts } from '../lib/delivery-probe.js';
import { processCoordinatorDeliveries } from '../lib/coordinator-delivery.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import type { SQSEvent } from 'aws-lambda';

const plan: DeliveryProbePlan = { version: '14B.delivery.1', experimentId: 'step14b-delivery-20990101-local001',
  configurationHash: `sha256:${'a'.repeat(64)}`, imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 2000 };
const secret = 'synthetic-secret-never-output';
function fixture() {
  const snapshot = { callback: { configuration_hash: plan.configurationHash, task_token: secret },
    admission: { kind: 'ADMISSION', cancelled: false, starts: 2, admission: {
      work: { experimentId: plan.experimentId, configurationHash: plan.configurationHash, taskClass: 'execution' },
      deadline: 1900, envelope: { imageDigest: plan.imageDigest, environment: 'dev', region: 'us-east-1',
        maxTaskStarts: 2, maxConcurrentTasks: 2, vcpu: 1, memoryGiB: 2 } } },
    metadata: { configuration_hash: plan.configurationHash, status: 'EXECUTION_QUEUED' } };
  let claimed = false, clock = 1000, reads = 0;
  const sends: { body: string; delay: number }[] = [], receipts: string[] = [];
  const ports: ProbePorts = {
    now: () => clock, async snapshot() { reads++; return snapshot; },
    async claim() { if (claimed) throw new Error(secret); claimed = true; },
    async send(body, delay) { sends.push({ body, delay }); return `00000000-0000-0000-0000-00000000000${sends.length}`; },
    async receipt(_i, id) { receipts.push(id); }
  };
  return { snapshot, ports, sends, receipts, reads: () => reads, setTime(t: number) { clock = t; } };
}
const event = () => ({ planHash: probePlanHash(plan) });

test('probe sends only pinned three-message plan and repeat invocation cannot send again', async () => {
  const f = fixture(); assert.deepEqual(await runDeliveryProbe(plan, event(), f.ports), { status: 'sent', acknowledged: 3 });
  assert.deepEqual(f.sends.map(s => s.delay), [0, 20, 60]); assert.equal(f.receipts.length, 3);
  for (const s of f.sends) { const b = JSON.parse(s.body); assert.equal(b.task_token, secret); assert.equal(b.experiment_id, plan.experimentId); }
  assert.equal((await runDeliveryProbe(plan, event(), f.ports)).status, 'inconclusive'); assert.equal(f.sends.length, 3);
});
test('concurrent probe invocations share one conditional claim', async () => {
  const f = fixture(); await Promise.all(Array.from({ length: 8 }, () => runDeliveryProbe(plan, event(), f.ports)));
  assert.equal(f.sends.length, 3);
});
test('wrong invocation, old ID, expiry and unbounded time refuse before data access', async () => {
  for (const input of [null, [], {}, { ...event(), body: secret }, { planHash: 'wrong' }]) {
    const f = fixture(); assert.equal((await runDeliveryProbe(plan, input, f.ports)).status, 'refused'); assert.equal(f.reads(), 0);
  }
  for (const time of [2000, -1, NaN, -10000]) {
    const f = fixture(); f.setTime(time); assert.equal((await runDeliveryProbe(plan, event(), f.ports)).status, 'refused'); assert.equal(f.reads(), 0);
  }
  const f = fixture(); assert.equal((await runDeliveryProbe({ ...plan, experimentId: 'step14b-interrupt-ready-20260911' }, event(), f.ports)).status, 'refused');
});
test('scope mismatch, cancellation, missing token and expanded compute reject without sends', async () => {
  const edits = [
    (f: ReturnType<typeof fixture>) => { f.snapshot.callback.configuration_hash = 'wrong'; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.callback.task_token = ''; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.admission.cancelled = true; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.admission.admission.envelope.maxTaskStarts = 3; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.admission.admission.envelope.imageDigest = 'wrong'; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.metadata.status = 'CANCELLED'; },
    (f: ReturnType<typeof fixture>) => { f.snapshot.admission.admission.deadline = 1001; }
  ];
  for (const edit of edits) { const f = fixture(); edit(f); assert.equal((await runDeliveryProbe(plan, event(), f.ports)).status, 'refused'); assert.equal(f.sends.length, 0); }
});
test('lost claim response and lost send response never trigger blind resend', async () => {
  for (const operation of ['claim', 'send', 'receipt'] as const) {
    const f = fixture(), original = f.ports[operation].bind(f.ports) as (...args: any[]) => Promise<any>;
    (f.ports as any)[operation] = async (...args: any[]) => { await original(...args); throw new Error(secret); };
    const result = await runDeliveryProbe(plan, event(), f.ports);
    assert.equal(result.status, 'inconclusive'); assert.ok(!JSON.stringify(result).includes(secret));
    const count = f.sends.length; assert.ok(count <= 1);
    await runDeliveryProbe(plan, event(), f.ports); assert.equal(f.sends.length, count);
  }
});
test('expiry during dispatch stops subsequent sends and preserves uncertainty', async () => {
  const f = fixture(); f.ports.receipt = async () => { f.setTime(2000); };
  assert.equal((await runDeliveryProbe(plan, event(), f.ports)).status, 'inconclusive'); assert.equal(f.sends.length, 1);
});
function batch(): SQSEvent {
  return { Records: [0, 1, 2].map(i => ({ messageId: `message-${i}`, attributes: { ApproximateReceiveCount: '2' },
    body: i === 1 ? secret : JSON.stringify({ schema_version: '1.0.0', task_class: 'execution', task_token: secret,
      experiment_id: plan.experimentId, input: { experiment_id: plan.experimentId, configuration_hash: plan.configurationHash } }) })) } as SQSEvent;
}
test('delivery receipts correlate IDs without exposing token, body or raw errors', async () => {
  const lines: string[] = []; let calls = 0;
  const result = await processCoordinatorDeliveries(batch(), async () => { if (++calls === 2) throw new Error(secret); return 'pending'; }, () => 1000, line => lines.push(line));
  assert.deepEqual(result.batchItemFailures, [{ itemIdentifier: 'message-1' }, { itemIdentifier: 'message-2' }]);
  assert.equal(lines.length, 3); assert.ok(!lines.join('').includes(secret)); assert.ok(!lines.join('').includes(plan.experimentId));
  assert.deepEqual(lines.map(s => JSON.parse(s).outcome), ['pending', 'retry', 'retry']);
  assert.equal(JSON.parse(lines[0]).message_id_sha256, contentHash(Buffer.from('message-0')));
});
test('logging failure does not change partial batch acknowledgements', async () => {
  const result = await processCoordinatorDeliveries(batch(), async () => 'complete', () => 1000, () => { throw new Error(secret); });
  assert.deepEqual(result.batchItemFailures, [{ itemIdentifier: 'message-1' }]);
});
