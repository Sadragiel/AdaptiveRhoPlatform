import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { serializeEpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';
import { EpochDecisionJournal, replayEpochJournal, parseEpochJournal, appendEpochDecision, appendEpochActivation } from '../lib/epoch-decision-journal.js';

const dir = resolve(__dirname, '../../schemas/examples/v14b');
const plan = JSON.parse(readFileSync(resolve(dir, 'epoch-work-plan.example.json'), 'utf8'));
const { decision } = JSON.parse(readFileSync(resolve(dir, 'controller-scale-down.expected.json'), 'utf8'));
const initial = (): EpochDecisionJournal => ({ version: '14B.decision-journal.1', initialPlan: serializeEpochWorkPlan(plan), initialWireHash: epochWorkPlanHash(plan), events: [] });
const closure = { sourceWireHash: epochWorkPlanHash(plan), terminal: true, totalStarts: 1, activeReservations: 0, runningTasks: 0 };
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

test('serialized history reconstructs pending and activated state without trusting cached fields', () => {
  const pending = replayEpochJournal(appendEpochDecision(initial(), decision));
  const restored = parseEpochJournal(pending.canonical, pending.journalHash);
  assert.equal(restored.state.pending!.target.desired_workers, 1);
  const activated = replayEpochJournal(appendEpochActivation(restored.journal, closure, 1000));
  assert.equal(activated.state.plan.epoch_id, decision.TargetEpochId);
  assert.equal(activated.totalStarts, 1); assert.equal(activated.state.pending, null);
  assert.equal(replayEpochJournal(appendEpochDecision(activated.journal, decision)).journalHash, activated.journalHash);
});

test('reordered maps normalize but corrupted digest and extra cached state are rejected', () => {
  const journal = appendEpochDecision(initial(), decision), a = replayEpochJournal(journal);
  const reordered = Object.fromEntries(Object.entries(journal).reverse()) as unknown as EpochDecisionJournal;
  assert.equal(replayEpochJournal(reordered).journalHash, a.journalHash);
  assert.throws(() => parseEpochJournal(a.canonical + '\n', a.journalHash));
  assert.throws(() => parseEpochJournal(a.canonical + '\n', digest(a.canonical + '\n')));
  assert.throws(() => replayEpochJournal({ ...journal, cachedState: {} } as EpochDecisionJournal));
});

test('forged transition and duplicate history fail even with a new outer digest', () => {
  const journal = appendEpochDecision(initial(), decision);
  const bad = structuredClone(journal); (bad.events[0] as any).decision.TargetExecutionProfileHash = plan.execution_profile_hash;
  assert.throws(() => parseEpochJournal(JSON.stringify(bad), digest(JSON.stringify(bad))));
  assert.throws(() => replayEpochJournal({ ...journal, events: [journal.events[0], journal.events[0]] }));
  assert.throws(() => appendEpochDecision(journal, { ...decision, Sequence: 2 }));
});

test('missing closure and exhausted starts cannot activate from a saved journal', () => {
  const pending = appendEpochDecision(initial(), decision);
  for (const bad of [{ ...closure, terminal: false }, { ...closure, runningTasks: 1 }, { ...closure, totalStarts: 2 }])
    assert.throws(() => appendEpochActivation(pending, bad, 1000));
  assert.throws(() => appendEpochActivation(pending, closure, 2000));
  assert.throws(() => appendEpochActivation(initial(), closure, 1000));
});

test('unknown versions and unbounded history cannot be loaded', () => {
  assert.throws(() => replayEpochJournal({ ...initial(), version: 'future' } as unknown as EpochDecisionJournal));
  assert.throws(() => replayEpochJournal({ ...initial(), events: Array.from({ length: 65 }, () => ({ kind: 'decision', decision })) }));
});
