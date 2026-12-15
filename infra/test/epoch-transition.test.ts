import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EpochDecisionStore } from '../lib/epoch-decision-store.js';
import { EpochDrain } from '../lib/epoch-drain.js';
import { EpochTransition } from '../lib/epoch-transition.js';
import { appendEpochDecision, replayEpochJournal } from '../lib/epoch-decision-journal.js';
import { serializeEpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';

const dir = resolve(__dirname, '../../schemas/examples/v14b');
const plan = JSON.parse(readFileSync(resolve(dir, 'epoch-work-plan.example.json'), 'utf8'));
const { decision } = JSON.parse(readFileSync(resolve(dir, 'controller-scale-down.expected.json'), 'utf8'));
function fixture(t: any) {
  const replay = replayEpochJournal(appendEpochDecision({ version: '14B.decision-journal.1',
    initialPlan: serializeEpochWorkPlan(plan), initialWireHash: epochWorkPlanHash(plan), events: [] }, decision));
  const source: any = { revision: 1, journalHash: replay.journalHash, replay,
    binding: { rootAdmissionId: plan.experiment_id, prepared: { envelope_hash: 'envelope', reserved_micro_usd: 2000 } } };
  const observed: any = { decisionRevision: 1, decisionHash: replay.journalHash, sourceWireHash: epochWorkPlanHash(plan),
    totalStarts: 0, stoppedSlots: [] };
  t.mock.method(EpochDecisionStore.prototype, 'inspect', async () => source);
  t.mock.method(EpochDrain.prototype, 'inspect', async () => observed);
  const rows = new Map<string, any>(), writes: any[] = [];
  const doc = { async send(command: any) {
    if (command.input.TransactItems) {
      writes.push(command.input);
      for (const item of command.input.TransactItems) {
        if (item.Put) rows.set(item.Put.Item.sk, structuredClone(item.Put.Item));
        if (item.Update) rows.set('STATE', { starts: observed.totalStarts, epoch_current: item.Update.ExpressionAttributeValues[':current'] });
      }
      return {};
    }
    assert.equal(command.input.ConsistentRead, true);
    return { Item: structuredClone(rows.get(command.input.Key.sk)) };
  } } as unknown as DynamoDBDocumentClient;
  return { source, observed, rows, writes, transition: new EpochTransition(doc, 'local-table') };
}

test('initial transition writes outcome, target and root together without accounting reset', async t => {
  const f = fixture(t);
  const result = await f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 1000);
  assert.equal(result.outcome, 'ABORTED_DRAIN'); assert.equal(result.target.epoch_id, decision.TargetEpochId);
  const tx = f.writes[0].TransactItems;
  assert.equal(tx.length, 4); assert.equal(tx[1].Update.UpdateExpression, 'SET epoch_current = :current');
  assert.match(tx[1].Update.ConditionExpression, /#starts = :starts/);
  assert.match(tx[1].Update.ConditionExpression, /reserved_micro_usd = :reserved/);
  assert.ok(!JSON.stringify(tx).includes('MONTH#'));
  const recovered = await f.transition.inspect(plan.campaign_id);
  assert.equal(recovered.journalHash, result.journalHash);
  assert.equal(recovered.totalStartsAtClosure, 0);
});

test('one stopped slot is fenced, two used starts cannot fund two target partitions', async t => {
  const f = fixture(t); f.observed.totalStarts = 1;
  f.observed.stoppedSlots = [{ token: 'token', taskArn: 'scoped-task' }];
  await f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 1000);
  const condition = f.writes[0].TransactItems[2].ConditionCheck;
  assert.match(condition.ConditionExpression, /#status = :stopped AND task_arn = :arn/);
  assert.equal(condition.ExpressionAttributeValues[':arn'], 'scoped-task');
  f.observed.totalStarts = 2;
  await assert.rejects(f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 1000), /capacity/);
  assert.equal(f.writes.length, 1);
});

test('expired, changed or stale decision cannot write transition', async t => {
  const f = fixture(t);
  await assert.rejects(f.transition.activateAbortedInitial(plan.campaign_id, 0, f.source.journalHash, 1000));
  await assert.rejects(f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 2000));
  f.observed.decisionHash = 'other';
  await assert.rejects(f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 1000));
  assert.equal(f.writes.length, 0);
});

test('missing or altered transition, target mapping and root pointer cannot reconcile', async t => {
  const f = fixture(t);
  await assert.rejects(f.transition.inspect(plan.campaign_id), /absent/);
  await f.transition.activateAbortedInitial(plan.campaign_id, 1, f.source.journalHash, 1000);
  const saved = structuredClone(f.rows.get('INITIAL_TRANSITION'));
  for (const change of [{ outcome: 'SUCCEEDED' }, { journal_hash: 'bad' }, { total_starts: 3 }, { target_wire_hash: 'bad' }]) {
    f.rows.set('INITIAL_TRANSITION', { ...saved, ...change }); await assert.rejects(f.transition.inspect(plan.campaign_id));
  }
  f.rows.set('INITIAL_TRANSITION', saved);
  f.rows.get('CAMPAIGN').root_admission_id = 'other'; await assert.rejects(f.transition.inspect(plan.campaign_id), /mapping/);
  f.rows.get('CAMPAIGN').root_admission_id = plan.experiment_id;
  f.rows.get('STATE').epoch_current.wire_hash = 'other'; await assert.rejects(f.transition.inspect(plan.campaign_id), /mapping/);
});
