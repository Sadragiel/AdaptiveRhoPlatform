import { createHash } from 'node:crypto';
import { EpochWorkPlan, epochWorkPlanHash, executionProfileHash, serializeEpochWorkPlan } from './epoch-work-plan.js';

// Numeric values deliberately match the existing Step11 C# enums, not a new policy.
interface Command { Kind: number; Value: string; ReasonCode: string }
export interface ControllerDecision {
  Sequence: number; Mode: number; SourceEpochId: string; TargetEpochId: string;
  SourceConfigurationHash: string; TargetConfigurationHash: string;
  SourceExecutionProfileHash: string; TargetExecutionProfileHash: string;
  RequiresNewEpoch: boolean; StopRequested: boolean; Commands: Command[]; ReasonCode: string;
}
const digest = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`;
const reason = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s) && !/[\r\n]/.test(s);

export function canonicalControllerDecision(d: ControllerDecision): string {
  if (!d || !Array.isArray(d.Commands) || d.Commands.some(c => !c || typeof c.Value !== 'string'
    || c.Value.length > 128 || !/^[A-Za-z0-9:._-]*$/.test(c.Value) || /[\r\n]/.test(c.Value)))
    throw new Error('unsupported decision encoding');
  const canonical: ControllerDecision = { Sequence: d.Sequence, Mode: d.Mode,
    SourceEpochId: d.SourceEpochId, TargetEpochId: d.TargetEpochId,
    SourceConfigurationHash: d.SourceConfigurationHash, TargetConfigurationHash: d.TargetConfigurationHash,
    SourceExecutionProfileHash: d.SourceExecutionProfileHash, TargetExecutionProfileHash: d.TargetExecutionProfileHash,
    RequiresNewEpoch: d.RequiresNewEpoch, StopRequested: d.StopRequested,
    Commands: d.Commands.map(c => ({ Kind: c.Kind, Value: c.Value, ReasonCode: c.ReasonCode })), ReasonCode: d.ReasonCode };
  if (Object.keys(d).length !== Object.keys(canonical).length || Object.keys(d).some(k => !Object.hasOwn(canonical, k))
    || d.Commands.some(c => Object.keys(c).length !== 3 || Object.keys(c).some(k => !['Kind', 'Value', 'ReasonCode'].includes(k))))
    throw new Error('unknown decision fields');
  return JSON.stringify(canonical);
}

/** Validates an actual Step11 decision against its source plan. No AWS operation. */
export function bridgeEpochDecision(source: EpochWorkPlan, d: ControllerDecision) {
  serializeEpochWorkPlan(source);
  if (!d || !Number.isSafeInteger(d.Sequence) || d.Sequence < 0 || ![0, 1, 2].includes(d.Mode)
    || !reason(d.ReasonCode) || typeof d.RequiresNewEpoch !== 'boolean' || typeof d.StopRequested !== 'boolean'
    || d.SourceEpochId !== source.epoch_id || d.SourceConfigurationHash !== source.configuration_hash
    || d.SourceExecutionProfileHash !== source.execution_profile_hash || !Array.isArray(d.Commands)
    || d.Commands.length < 1 || d.Commands.length > 9
    || d.Commands.some(c => !c || !Number.isInteger(c.Kind) || c.Kind < 0 || c.Kind > 8
      || typeof c.Value !== 'string' || !reason(c.ReasonCode))
    || new Set(d.Commands.map(c => c.Kind)).size !== d.Commands.length) throw new Error('decision source or command invalid');
  const next = { ...source };
  const number = (s: string) => {
    if (!/^[0-9]+$/.test(s) || s.length > 10) throw new Error('invalid integer command');
    const n = Number(s); if (!Number.isSafeInteger(n) || n > 2147483647) throw new Error('invalid integer command'); return n;
  };
  for (const c of d.Commands) {
    switch (c.Kind) {
      case 2: next.distinguished_bits = number(c.Value); break;
      case 3: next.batch_size = number(c.Value); break;
      case 4: next.desired_workers = number(c.Value); break;
      case 5: next.task_allocation = number(c.Value); break;
      case 6: next.restart_limit = number(c.Value); break;
      case 7: next.configuration_hash = c.Value; break;
    }
  }
  if (d.StopRequested) {
    if (d.RequiresNewEpoch || d.Commands.length !== 1 || d.Commands[0].Kind !== 1) throw new Error('invalid stop decision');
  } else if (!d.RequiresNewEpoch) {
    if (d.Commands.length !== 1 || d.Commands[0].Kind !== 0) throw new Error('changes require epoch boundary');
  } else {
    if (d.Commands.some(c => c.Kind === 0 || c.Kind === 1) || d.TargetEpochId === source.epoch_id
      || JSON.stringify(next) === JSON.stringify(source)) throw new Error('invalid epoch transition');
    next.epoch_id = d.TargetEpochId; next.experiment_id = `${source.experiment_id}-${d.TargetEpochId}`;
  }
  next.execution_profile_hash = executionProfileHash(next);
  if (next.epoch_id !== d.TargetEpochId || next.configuration_hash !== d.TargetConfigurationHash
    || next.execution_profile_hash !== d.TargetExecutionProfileHash
    || d.Commands.some(c => c.Kind === 8 && c.Value !== next.execution_profile_hash)) throw new Error('decision target profile mismatch');
  serializeEpochWorkPlan(next);
  return Object.freeze({ sourceWireHash: epochWorkPlanHash(source), target: Object.freeze(next),
    targetWireHash: epochWorkPlanHash(next), sequence: d.Sequence, decisionHash: digest(canonicalControllerDecision(d)),
    requiresNewEpoch: d.RequiresNewEpoch, stopRequested: d.StopRequested });
}

export interface EpochDecisionState {
  plan: EpochWorkPlan; lastSequence: number; lastDecisionHash: string | null;
  pending: ReturnType<typeof bridgeEpochDecision> | null; stopped: boolean;
}

// State is a reducer input/output, not a lease or persistence transaction. The host must CAS it.
export function receiveEpochDecision(state: EpochDecisionState, decision: ControllerDecision): EpochDecisionState {
  // Bridge against pending source on replay; after activation exact replay uses saved command hash.
  // Canonical decision shape/order is preserved by the trusted C# exporter.
  const replayHash = digest(canonicalControllerDecision(decision));
  if (decision.Sequence === state.lastSequence && replayHash === state.lastDecisionHash) return state;
  if (decision.Sequence <= state.lastSequence || state.stopped || state.pending) throw new Error('stale conflicting or undrained decision');
  const intent = bridgeEpochDecision(state.plan, decision);
  return { ...state, lastSequence: intent.sequence, lastDecisionHash: intent.decisionHash,
    stopped: intent.stopRequested, pending: intent.requiresNewEpoch ? intent : null };
}

export interface EpochClosureSnapshot {
  sourceWireHash: string; terminal: boolean; totalStarts: number; activeReservations: number; runningTasks: number;
}

/** Caller must obtain this evidence and update state atomically in its durable host.
 * Pure validation cannot turn caller-supplied zeros into cloud closure proof. */
export function activateEpochDecision(state: EpochDecisionState, closure: EpochClosureSnapshot, now: number): EpochDecisionState {
  const pending = state.pending;
  serializeEpochWorkPlan(state.plan);
  if (!pending || state.stopped || closure.terminal !== true || closure.sourceWireHash !== epochWorkPlanHash(state.plan)
    || !Number.isSafeInteger(closure.totalStarts) || closure.totalStarts < 0
    || closure.totalStarts > state.plan.maximum_total_starts || closure.activeReservations !== 0 || closure.runningTasks !== 0
    || !Number.isSafeInteger(now) || now < 0 || now >= state.plan.deadline_unix_seconds
    || pending.sourceWireHash !== closure.sourceWireHash || pending.sequence !== state.lastSequence
    || pending.decisionHash !== state.lastDecisionHash || pending.targetWireHash !== epochWorkPlanHash(pending.target)
    || state.plan.maximum_total_starts - closure.totalStarts < pending.target.logical_partitions)
    throw new Error('epoch lacks terminal closure or remaining campaign capacity');
  for (const key of ['campaign_id', 'logical_partitions', 'maximum_concurrent_workers', 'maximum_total_starts', 'deadline_unix_seconds'] as const)
    if (pending.target[key] !== state.plan[key]) throw new Error('immutable campaign bounds changed');
  return { ...state, plan: pending.target, pending: null };
}
