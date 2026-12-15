import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './epoch-result-fixture.js';
import { serializeEpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';
import { inspectEpochCompletionCandidate } from '../lib/epoch-completion-candidate.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { commitEpochCompletionDecision, inspectEpochCompletionDecision } from '../lib/epoch-completion-decision.js';
import { publishEpochCompletionArtifact, reconcileEpochCompletionArtifact } from '../lib/epoch-completion-artifact.js';
import { workKey } from '../lib/cloud-worker-contract.js';
import { sendEpochCompletionCallback } from '../lib/epoch-callback-send.js';
import { inspectEpochCallbackHistory, reconcileEpochCallback } from '../lib/epoch-callback-reconcile.js';
import { advanceEpochCompletion } from '../lib/epoch-completion-coordinator.js';
import { pollEpochCompletion } from '../lib/epoch-completion-route.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';

function setup() {
  const e = fixture().expected, plan = JSON.parse(e.canonicalPlan), root = plan.experiment_id;
  const tokens = [e.launchToken, '22222222-2222-4222-8222-222222222222'];
  const rows = new Map<string, any>(), key = (pk: string, sk: string) => pk + '/' + sk;
  const state = { kind: 'ADMISSION', cancelled: false, active: 0, envelope_hash: 'envelope',
    epoch_current: { campaign: plan.campaign_id, epoch_id: plan.epoch_id, experiment_id: root, wire_hash: e.wireHash },
    admission: { deadline: plan.deadline_unix_seconds, work: { experimentId: root, configurationHash: plan.configuration_hash, taskClass: 'execution' } } };
  const metadata = { status: 'EXECUTION_QUEUED', configuration_hash: plan.configuration_hash,
    execution_arn: 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:synthetic' };
  const callback = { configuration_hash: plan.configuration_hash, delivered: false, task_token: 'synthetic-secret' };
  rows.set(key('ADMISSION#' + root, 'STATE'), state);
  rows.set(key('EXPERIMENT#' + root, 'METADATA'), metadata);
  rows.set(key('CALLBACK#' + root, 'EXECUTION'), callback);
  const slots = tokens.map((token, i) => {
    rows.set(key('EPOCH_CAMPAIGN#' + plan.campaign_id, 'PARTITION#' + plan.epoch_id + '#' + i),
      { version: '14B.epoch-assignment.1', token, root_admission_id: root, wire_plan_hash: e.wireHash });
    const slot = { version: '14B.epoch-slot.1', token, partition_index: i, wire_plan_hash: e.wireHash,
      experiment_id: root, configuration_hash: plan.configuration_hash, status: 'STOPPED',
      task_arn: 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + String(i).repeat(32) };
    rows.set(key('ADMISSION#' + root, 'LAUNCH#' + token), slot); return slot;
  });
  for (const token of tokens) rows.set(key('ADMISSION#' + root, 'VERIFIED_RESULT#' + token), { synthetic: true });
  const writes: any[] = []; const faults = { lostReply: false, cancelAtCommit: false, lostArtifactReply: false,
    lostSendClaim: false, cancelAfterSendClaim: false, lostAck: false };
  const doc: any = { send: async (c: any) => {
    const read = (k: any) => ({ Item: structuredClone(rows.get(key(k.pk, k.sk))) });
    if (c.constructor.name === 'TransactWriteCommand') {
      writes.push(c.input); const items = c.input.TransactItems, update = items[0].Update;
      if (['EPOCH_CALLBACK_SEND', 'EPOCH_CALLBACK_ACK'].includes(items.at(-1).Put.Item.sk)) {
        const record = items.at(-1).Put.Item, k = key(record.pk, record.sk);
        if (rows.has(k)) throw new Error('conditional rejection'); rows.set(k, record);
        if (record.sk === 'EPOCH_CALLBACK_SEND') {
          if (faults.cancelAfterSendClaim) metadata.status = 'CANCELLED';
          if (faults.lostSendClaim) throw new Error('lost send claim');
        } else { callback.delivered = true; if (faults.lostAck) throw new Error('lost ack'); }
        return {};
      }
      if (items.at(-1).Put.Item.sk === 'EPOCH_COMPLETION_ARTIFACT') {
        assert.equal(items.length, 5);
        const record = items.at(-1).Put.Item, k = key(record.pk, record.sk);
        if (rows.has(k)) throw new Error('conditional rejection'); rows.set(k, record);
        if (faults.lostArtifactReply) throw new Error('lost artifact reply'); return {};
      }
      assert.match(update.ConditionExpression, /attribute_not_exists\(epoch_completion\)/);
      assert.equal(items.length, 10); // root, metadata, callback, 3 per partition, decision
      assert.equal(items[2].ConditionCheck.ExpressionAttributeValues[':t'], callback.task_token);
      const decisionKey = key('ADMISSION#' + root, 'EPOCH_COMPLETION');
      if (rows.has(decisionKey) || faults.cancelAtCommit) throw new Error('conditional rejection');
      (state as any).epoch_completion = update.ExpressionAttributeValues[':h'];
      rows.set(decisionKey, structuredClone(items.at(-1).Put.Item));
      if (faults.lostReply) throw new Error('lost committed reply');
      return {};
    }
    if (c.constructor.name === 'GetCommand') return read(c.input.Key);
    assert.equal(c.constructor.name, 'TransactGetCommand'); return { Responses: c.input.TransactItems.map((i: any) => read(i.Get.Key)) };
  } };
  const registry: any = { inspect: async () => ({ rootAdmissionId: root, prepared: {
    canonical_plan: serializeEpochWorkPlan(plan), wire_plan_hash: epochWorkPlanHash(plan), envelope_hash: 'envelope' } }) };
  const transition: any = { inspect: async () => ({ target: plan }) };
  const store: any = { inspect: async () => ({}), inspectionExpectation: async (_: string, token: string) => ({ ...e, rootAdmissionId: root,
    launchToken: token, partitionIndex: tokens.indexOf(token) }) };
  const control = { mutate: () => {}, time: 1 };
  const inputs: any = { load: async () => ({ bytes: Buffer.from('input') }) };
  const publisher: any = { reconcile: async (_: string, token: string) => {
    control.mutate(); return { artifact: { key: token }, verified: { discreteLog: '203', knownAnswerMatched: true } };
  } };
  const args = [doc, 'local-table', registry, transition, store, inputs, publisher, e.canonicalPlan, e.wireHash, () => control.time] as const;
  return { state, slots, metadata, callback, control, plan, faults, writes,
    removeResult: () => rows.delete(key('ADMISSION#' + root, 'VERIFIED_RESULT#' + tokens[1])),
    poll: (sfn: any, artifacts: any) => pollEpochCompletion(sfn, artifacts, ...args),
    mainTick: (sfn: any, artifacts: any, configured = true) => new ExecutionCoordinator(doc,
      { inspect: async () => state } as any, { launch: async () => { throw new Error('legacy launch forbidden'); } } as any,
      artifacts, {} as any, sfn, configured ? { tick: async () => pollEpochCompletion(sfn, artifacts, ...args) } : undefined).tick(root, control.time),
    commit: () => commitEpochCompletionDecision(...args),
    publish: (artifacts: any) => publishEpochCompletionArtifact(artifacts, ...args),
    send: (sfn: any, artifacts: any) => sendEpochCompletionCallback(sfn, artifacts, ...args),
    advance: (sfn: any, artifacts: any) => advanceEpochCompletion(sfn, artifacts, ...args),
    history: (sfn: any, artifacts: any) => inspectEpochCallbackHistory(doc, 'local-table', root, artifacts, sfn),
    reconcileCallback: (sfn: any, artifacts: any) => reconcileEpochCallback(doc, 'local-table', root, artifacts, sfn),
    recoverArtifact: (artifacts: any) => reconcileEpochCompletionArtifact(doc, 'local-table', root, artifacts),
    reconcile: () => inspectEpochCompletionDecision(doc, 'local-table', root),
    run: (clock = () => control.time) => inspectEpochCompletionCandidate(doc, 'local-table', registry, transition, store, inputs, publisher,
      e.canonicalPlan, e.wireHash, clock) };
}
test('composes real inspectors, hashes evidence and exposes no callback secret', async () => {
  const f = setup(), result = await f.run();
  assert.equal(result.sha256, contentHash(Buffer.from(result.canonical)));
  assert.equal(result.canonical.includes(f.callback.task_token), false);
  assert.equal(JSON.parse(result.canonical).completion.outcome, 'KNOWN_ANSWER_CONFIRMED');
});
test('callback rotation or delivery during artifact inspection rejects', async () => {
  const f = setup(); f.control.mutate = () => { f.callback.task_token = 'rotated-secret'; };
  await assert.rejects(f.run(), /binding changed/);
  const g = setup(); g.control.mutate = () => { g.callback.delivered = true; };
  await assert.rejects(g.run(), /callback unavailable/);
});
test('completion requires drained reservations and active workflow', async () => {
  const f = setup(); f.state.active = 1; await assert.rejects(f.run(), /not drained/);
  const g = setup(); g.slots[1].status = 'RESERVED'; await assert.rejects(g.run(), /not drained/);
  const h = setup(); h.control.mutate = () => { h.metadata.status = 'CANCELLED'; };
  await assert.rejects(h.run(), /workflow not active/);
});
test('expiry during reconciliation or backward clock prevents candidate', async () => {
  const f = setup(); f.control.mutate = () => { f.control.time = f.plan.deadline_unix_seconds; };
  await assert.rejects(f.run(), /time/);
  const g = setup(); g.control.mutate = () => { g.control.time = 0; };
  await assert.rejects(g.run(), /backwards/);
});
test('time is checked again after final database reads', async () => {
  for (const final of [NaN, 0, setup().plan.deadline_unix_seconds]) {
    const f = setup(); let calls = 0;
    await assert.rejects(f.run(() => ++calls < 3 ? 1 : final), /time invalid or expired/);
  }
});
test('concurrent completion attempts commit once and do not modify budget counters', async () => {
  const f = setup(); const results = await Promise.allSettled(Array.from({ length: 8 }, () => f.commit()));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.state.active, 0); assert.equal(f.state.cancelled, false);
  assert.equal((await f.reconcile()).sha256, (results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value.sha256);
  for (const write of f.writes) assert.equal(JSON.stringify(write).includes('EXECUTION_GLOBAL'), false);
});
test('lost decision reply is recovered by read-only inspection, not a repeated commit', async () => {
  const f = setup(); f.faults.lostReply = true;
  await assert.rejects(f.commit(), /lost committed reply/);
  const writes = f.writes.length, decision = await f.reconcile(); assert.match(decision.sha256, /^sha256:/);
  assert.equal(f.writes.length, writes); await assert.rejects(f.commit(), /conditional rejection/);
});
test('transaction rejection yields no recoverable decision', async () => {
  const f = setup(); f.faults.cancelAtCommit = true;
  await assert.rejects(f.commit(), /conditional rejection/); await assert.rejects(f.reconcile(), /absent or corrupt/);
});
function artifactDouble() {
  let bytes: Buffer;
  return { put: async (work: any, value: Uint8Array) => {
    bytes = Buffer.from(value); const sha256 = contentHash(bytes);
    return { key: workKey(work) + '/objects/' + sha256.slice(7), versionId: 'synthetic', sha256, bytes: bytes.length };
  }, get: async () => bytes };
}
test('completion artifact is read back and pinned once, never sent as callback', async () => {
  const f = setup(); await f.commit(); const a = artifactDouble();
  const ref = await f.publish(a); assert.equal(ref.sha256, (await f.reconcile()).sha256);
  await assert.rejects(f.publish(a), /conditional rejection/); assert.equal(f.callback.delivered, false);
});
test('corrupt readback and cancellation during publication cannot pin an artifact', async () => {
  const f = setup(); await f.commit(); const a = artifactDouble(); a.get = async () => Buffer.from('corrupt');
  await assert.rejects(f.publish(a), /readback mismatch/); assert.equal(f.writes.length, 1);
  const g = setup(); await g.commit(); const original = artifactDouble();
  await assert.rejects(g.publish({ ...original, get: async () => { g.metadata.status = 'CANCELLED'; return original.get(); } }));
  assert.equal(g.writes.length, 1);
});
test('lost artifact pin reply recovers without another write', async () => {
  const f = setup(); await f.commit(); f.faults.lostArtifactReply = true; const a = artifactDouble();
  await assert.rejects(f.publish(a), /lost artifact reply/); const writes = f.writes.length;
  assert.equal((await f.recoverArtifact(a)).sha256, (await f.reconcile()).sha256);
  assert.equal(f.writes.length, writes);
});
test('concurrent callback senders perform one SDK call and acknowledge only that result', async () => {
  const f = setup(); await f.commit(); const a = artifactDouble(); await f.publish(a); let sends = 0;
  const sfn = { config: { maxAttempts: async () => 1 }, send: async (c: any) => {
    assert.equal(c.constructor.name, 'SendTaskSuccessCommand'); sends++; return {};
  } };
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => f.send(sfn, a)));
  assert.equal(sends, 1); assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.callback.delivered, true);
});
test('lost claim or cancellation after claim produces zero callback sends', async () => {
  for (const flag of ['lostSendClaim', 'cancelAfterSendClaim'] as const) {
    const f = setup(); await f.commit(); const a = artifactDouble(); await f.publish(a); f.faults[flag] = true;
    let sends = 0; const sfn = { config: { maxAttempts: async () => 1 }, send: async () => { sends++; } };
    await assert.rejects(f.send(sfn, a)); assert.equal(sends, 0);
  }
});
test('uncertain callback response is redacted and cannot be blindly resent', async () => {
  const f = setup(); await f.commit(); const a = artifactDouble(); await f.publish(a); let sends = 0;
  const sfn = { config: { maxAttempts: async () => 1 }, send: async () => { sends++; throw new Error('secret'); } };
  await assert.rejects(f.send(sfn, a), /response uncertain/);
  await assert.rejects(f.send(sfn, a), /conditional rejection/);
  assert.equal(sends, 1); assert.equal(f.callback.delivered, false);
});
test('callback retry-enabled SDK is rejected before writes', async () => {
  const f = setup(); await assert.rejects(f.send({ config: { maxAttempts: async () => 3 } }, artifactDouble()), /retries/);
  assert.equal(f.writes.length, 0);
});
async function uncertainDelivery() {
  const f = setup(); await f.commit(); const a = artifactDouble(); await f.publish(a); let output = '';
  await assert.rejects(f.send({ config: { maxAttempts: async () => 1 }, send: async (c: any) => {
    output = c.input.output; throw new Error('lost');
  } }, a));
  const event = { id: 12, type: 'TaskSucceeded', timestamp: new Date(2000), taskSucceededEventDetails: { output } };
  return { f, a, event };
}
test('history proves lost callback response and repeated reconciliation does not write twice', async () => {
  const { f, a, event } = await uncertainDelivery(); let pages = 0;
  const sfn = { send: async (c: any) => { assert.equal(c.constructor.name, 'GetExecutionHistoryCommand');
    pages++; return c.input.nextToken ? { events: [event] } : { events: [], nextToken: 'next' }; } };
  const writes = f.writes.length; assert.equal((await f.history(sfn, a)).eventId, 12); assert.equal(f.writes.length, writes);
  await f.reconcileCallback(sfn, a); assert.equal(f.callback.delivered, true);
  const after = f.writes.length; await f.reconcileCallback(sfn, a); assert.equal(f.writes.length, after); assert.equal(pages, 6);
});
test('wrong output, old event and wrong event type do not prove delivery', async () => {
  for (const change of [(e: any) => e.taskSucceededEventDetails.output += ' ',
    (e: any) => e.timestamp = new Date(0), (e: any) => e.type = 'ExecutionSucceeded',
    (e: any) => e.taskSucceededEventDetails.outputDetails = { truncated: true }]) {
    const { f, a, event } = await uncertainDelivery(); change(event);
    await assert.rejects(f.history({ send: async () => ({ events: [event] }) }, a), /not yet proven/);
    assert.equal(f.callback.delivered, false);
  }
});
test('repeated history pagination and unavailable history never imply acceptance', async () => {
  const { f, a } = await uncertainDelivery();
  await assert.rejects(f.history({ send: async () => ({ nextToken: 'repeat' }) }, a), /pagination repeated/);
  await assert.rejects(f.history({ send: async () => { throw new Error('unavailable'); } }, a), /unavailable/);
  assert.equal(f.callback.delivered, false);
});
test('lost reconciliation ACK reply recovers without resend or undoing cancellation', async () => {
  const { f, a, event } = await uncertainDelivery(); f.faults.lostAck = true; f.state.cancelled = true;
  const history = { send: async () => ({ events: [event] }) };
  await assert.rejects(f.reconcileCallback(history, a), /lost ack/);
  const writes = f.writes.length; await f.reconcileCallback(history, a);
  assert.equal(f.writes.length, writes); assert.equal(f.state.cancelled, true); assert.equal(f.callback.delivered, true);
});
function workflowDouble() {
  let output = '', sends = 0;
  const sfn = { config: { maxAttempts: async () => 1 }, send: async (c: any) => {
    if (c.constructor.name === 'SendTaskSuccessCommand') { output = c.input.output; sends++; return {}; }
    assert.equal(c.constructor.name, 'GetExecutionHistoryCommand');
    return { events: output ? [{ type: 'TaskSucceeded', id: 12, timestamp: new Date(2000), taskSucceededEventDetails: { output } }] : [] };
  } };
  return { sfn, sends: () => sends };
}
test('completion coordinator runs full path then resumes from persisted receipt without resend', async () => {
  const f = setup(), a = artifactDouble(), w = workflowDouble();
  assert.equal((await f.advance(w.sfn, a)).status, 'DELIVERED'); const writes = f.writes.length;
  assert.equal((await f.advance(w.sfn, a)).recovered, true);
  assert.equal(w.sends(), 1); assert.equal(f.writes.length, writes);
});
test('completion coordinator resumes lost decision and artifact replies from durable stages', async () => {
  for (const flag of ['lostReply', 'lostArtifactReply'] as const) {
    const f = setup(), a = artifactDouble(), w = workflowDouble(); f.faults[flag] = true;
    await assert.rejects(f.advance(w.sfn, a)); assert.equal(w.sends(), 0);
    f.faults[flag] = false; assert.equal((await f.advance(w.sfn, a)).status, 'DELIVERED'); assert.equal(w.sends(), 1);
  }
});
test('completion coordinator never resends a committed claim lacking history proof', async () => {
  const f = setup(), a = artifactDouble(), w = workflowDouble(); f.faults.lostSendClaim = true;
  await assert.rejects(f.advance(w.sfn, a), /lost send claim/);
  const writes = f.writes.length; f.faults.lostSendClaim = false;
  await assert.rejects(f.advance(w.sfn, a), /not yet proven/);
  assert.equal(w.sends(), 0); assert.equal(f.writes.length, writes);
});
test('epoch poll heartbeats pending work without completion writes or legacy launches', async () => {
  const f = setup(); f.removeResult(); let beats = 0;
  const sfn = { config: { maxAttempts: async () => 1 }, send: async (c: any) => {
    assert.equal(c.constructor.name, 'SendTaskHeartbeatCommand'); beats++; return {};
  } };
  assert.equal(await f.mainTick(sfn, artifactDouble()), 'pending'); assert.equal(beats, 1); assert.equal(f.writes.length, 0);
});
test('main coordinator routes ready epoch through new completion flow', async () => {
  const f = setup(), a = artifactDouble(), w = workflowDouble();
  assert.equal(await f.mainTick(w.sfn, a), 'complete'); assert.equal(w.sends(), 1);
  assert.equal(await f.mainTick(w.sfn, a), 'complete'); assert.equal(w.sends(), 1);
});
test('epoch without route cannot fall through to fixed-partition legacy coordinator', async () => {
  const f = setup(); await assert.rejects(f.mainTick(workflowDouble().sfn, artifactDouble(), false), /route unavailable/);
  assert.equal(f.writes.length, 0);
});
test('pending cancellation prevents even heartbeat', async () => {
  const f = setup(); f.removeResult(); f.metadata.status = 'CANCELLED';
  await assert.rejects(f.poll({ send: async () => { assert.fail('unexpected heartbeat'); } }, artifactDouble()), /callback unavailable/);
  assert.equal(f.writes.length, 0);
});
