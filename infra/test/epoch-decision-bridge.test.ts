import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EpochWorkPlan, epochWorkPlanHash } from '../lib/epoch-work-plan.js';
import { ControllerDecision, EpochDecisionState, bridgeEpochDecision, receiveEpochDecision, activateEpochDecision } from '../lib/epoch-decision-bridge.js';

const dir = resolve(__dirname, '../../schemas/examples/v14b');
const plan: EpochWorkPlan = JSON.parse(readFileSync(resolve(dir, 'epoch-work-plan.example.json'), 'utf8'));
const fixture = JSON.parse(readFileSync(resolve(dir, 'controller-scale-down.expected.json'), 'utf8'));
const decision: ControllerDecision = fixture.decision;
const initial = (): EpochDecisionState => ({ plan, lastSequence: -1, lastDecisionHash: null, pending: null, stopped: false });

test('actual C# Step11 vector maps all commands and matches both decision and target wire hashes', () => {
  const mapped = bridgeEpochDecision(plan, decision);
  assert.equal(mapped.decisionHash, fixture.decision_hash); assert.equal(mapped.targetWireHash, fixture.target_wire_hash);
  assert.equal(mapped.target.desired_workers, 1); assert.equal(mapped.target.task_allocation, 1);
  assert.equal(mapped.target.maximum_total_starts, 3); assert.equal(mapped.target.logical_partitions, 2);
});

test('reordered durable maps and duplicate decisions replay without a new transition', () => {
  const waiting = receiveEpochDecision(initial(), decision);
  const reordered = Object.fromEntries(Object.entries(decision).reverse()) as unknown as ControllerDecision;
  assert.strictEqual(receiveEpochDecision(waiting, reordered), waiting);
  assert.throws(() => receiveEpochDecision(waiting, { ...decision, ReasonCode: 'conflict' }));
  assert.throws(() => receiveEpochDecision(waiting, { ...decision, Sequence: 2 }));
  const resumed: EpochDecisionState = JSON.parse(JSON.stringify(waiting));
  const active = activateEpochDecision(resumed, { sourceWireHash: epochWorkPlanHash(plan), terminal: true,
    totalStarts: 1, activeReservations: 0, runningTasks: 0 }, 1000);
  assert.equal(active.plan.epoch_id, decision.TargetEpochId);
  assert.strictEqual(receiveEpochDecision(active, reordered), active);
});

test('closure capacity deadline and immutable bounds fail closed', () => {
  const state = receiveEpochDecision(initial(), decision);
  const closure = { sourceWireHash: epochWorkPlanHash(plan), terminal: true, totalStarts: 1, activeReservations: 0, runningTasks: 0 };
  for (const bad of [{ ...closure, terminal: false }, { ...closure, activeReservations: 1 }, { ...closure, runningTasks: 1 },
    { ...closure, totalStarts: 2 }, { ...closure, totalStarts: -1 }, { ...closure, sourceWireHash: 'foreign' }])
    assert.throws(() => activateEpochDecision(state, bad, 1000));
  assert.throws(() => activateEpochDecision(state, closure, 2000));
  const target = { ...state.pending!.target, maximum_total_starts: 2 };
  const corrupted = { ...state, pending: { ...state.pending!, target, targetWireHash: epochWorkPlanHash(target) } };
  assert.throws(() => activateEpochDecision(corrupted, closure, 1000));
});

test('forged commands profiles and cross-epoch sources cannot reach a valid intent', () => {
  for (const bad of [ { ...decision, SourceEpochId: 'other' }, { ...decision, TargetExecutionProfileHash: plan.execution_profile_hash },
    { ...decision, RequiresNewEpoch: false }, { ...decision, Commands: [...decision.Commands, decision.Commands[0]] },
    { ...decision, Commands: [{ Kind: 4, Value: '3', ReasonCode: 'too-many' }] },
    { ...decision, Commands: [{ Kind: 4, Value: '1.0', ReasonCode: 'invalid' }] },
    { ...decision, Mode: 9 }, { ...decision, Sequence: Number.MAX_SAFE_INTEGER + 1 } ])
    assert.throws(() => bridgeEpochDecision(plan, bad));
});

test('budget stop has no new epoch and prevents later decisions', () => {
  const stop: ControllerDecision = { ...decision, TargetEpochId: plan.epoch_id, TargetConfigurationHash: plan.configuration_hash,
    TargetExecutionProfileHash: plan.execution_profile_hash, RequiresNewEpoch: false, StopRequested: true,
    Commands: [{ Kind: 1, Value: '', ReasonCode: 'budget_stop' }], ReasonCode: 'budget_stop' };
  const state = receiveEpochDecision(initial(), stop);
  assert.equal(state.stopped, true); assert.equal(state.pending, null); assert.equal(state.plan, plan);
  assert.strictEqual(receiveEpochDecision(state, stop), state);
  assert.throws(() => receiveEpochDecision(state, { ...decision, Sequence: 4 }));
});
