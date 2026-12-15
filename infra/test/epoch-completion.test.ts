import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectEpochCompletion } from '../lib/epoch-completion.js';
import { fixture } from './epoch-result-fixture.js';
function setup() {
  const e = fixture().expected, p = JSON.parse(e.canonicalPlan), tokens = [e.launchToken, '22222222-2222-4222-8222-222222222222'];
  const root: any = { cancelled: false, active: 2, epoch_current: { campaign: p.campaign_id, wire_hash: e.wireHash } };
  const assignments = tokens.map(token => ({ version: '14B.epoch-assignment.1', token, root_admission_id: 'root', wire_plan_hash: e.wireHash }));
  const slots = tokens.map((token, i) => ({ version: '14B.epoch-slot.1', token, partition_index: i,
    wire_plan_hash: e.wireHash, experiment_id: p.experiment_id, configuration_hash: p.configuration_hash, status: 'RESERVED',
    task_arn: 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + String(i).repeat(32) }));
  const metadata = { status: 'EXECUTION_QUEUED' };
  let snapshots = 0; const control = { mutate: false, missing: false, conflict: false, drift: false,
    cancelWorkflow: false, absentWorkflow: false };
  const commands: string[] = [];
  const doc: any = { send: async (c: any) => {
    commands.push(c.constructor.name);
    if (c.constructor.name === 'GetCommand') return { Item: assignments[Number(c.input.Key.sk.slice(-1))] };
    assert.equal(c.constructor.name, 'TransactGetCommand'); snapshots++;
    if (control.mutate && snapshots === 2) root.cancelled = true;
    assert.deepEqual(c.input.TransactItems.at(-1).Get.Key, { pk: 'EXPERIMENT#root', sk: 'METADATA' });
    if (control.cancelWorkflow && snapshots === 2) metadata.status = 'CANCELLED';
    return { Responses: [root, assignments[0], slots[0], assignments[1], slots[1],
      control.absentWorkflow ? undefined : metadata].map(Item => ({ Item })) };
  } };
  const store: any = { inspectionExpectation: async (_: string, token: string) => ({ ...e, launchToken: token,
    partitionIndex: tokens.indexOf(token), imageDigest: control.drift && token === tokens[1] ? 'other' : e.imageDigest }) };
  const inputs: any = { load: async () => ({ bytes: Buffer.from('input') }) };
  const publisher: any = { reconcile: async (_: string, token: string) => {
    if (control.missing && token === tokens[1]) throw new Error('missing result');
    return { artifact: { key: token }, verified: { discreteLog: control.conflict && token === tokens[1] ? '204' : '203', knownAnswerMatched: true } };
  } };
  return { root, slots, control, metadata, assignments, commands, run: () => inspectEpochCompletion(doc, 'local-table', store, inputs, publisher, 'root', e.canonicalPlan, e.wireHash) };
}
test('complete results are not confused with stopped reservations; inspection is read-only', async () => {
  const f = setup(); let result = JSON.parse((await f.run()).canonical);
  assert.equal(result.outcome, 'KNOWN_ANSWER_CONFIRMED'); assert.equal(result.allReservationsStopped, false);
  f.root.active = 0; f.slots.forEach(s => s.status = 'STOPPED');
  result = JSON.parse((await f.run()).canonical); assert.equal(result.allReservationsStopped, true);
  assert.ok(f.commands.every(c => ['GetCommand', 'TransactGetCommand'].includes(c)));
});
test('partial, conflicting or mixed-provenance result sets cannot complete', async () => {
  for (const key of ['missing', 'conflict', 'drift'] as const) {
    const f = setup(); f.control[key] = true; await assert.rejects(f.run());
  }
});
test('cancellation during artifact inspection invalidates final snapshot', async () => {
  const f = setup(); f.control.mutate = true; await assert.rejects(f.run(), /no longer current/);
});
test('duplicate assignments and wrong partition reject completion', async () => {
  const f = setup(); f.assignments[1].token = f.assignments[0].token; await assert.rejects(f.run(), /ambiguous/);
  const g = setup(); g.slots[1].partition_index = 0; await assert.rejects(g.run(), /changed/);
});

test('absent, terminal and unknown workflow states cannot complete', async () => {
  for (const status of ['CANCELLED', 'FAILED', 'COMPLETED', 'SUCCEEDED', 'UNKNOWN', '']) {
    const f = setup(); f.metadata.status = status; await assert.rejects(f.run(), /workflow not active/);
  }
  const f = setup(); f.control.absentWorkflow = true; await assert.rejects(f.run(), /workflow not active/);
});

test('workflow cancellation during artifact reads fails despite unchanged admission', async () => {
  const f = setup(); f.control.cancelWorkflow = true;
  await assert.rejects(f.run(), /workflow not active/); assert.equal(f.root.cancelled, false);
});
