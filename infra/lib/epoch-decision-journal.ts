import { createHash } from 'node:crypto';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { ControllerDecision, EpochClosureSnapshot, EpochDecisionState, canonicalControllerDecision,
  receiveEpochDecision, activateEpochDecision } from './epoch-decision-bridge.js';

type Event = { kind: 'decision'; decision: ControllerDecision }
  | { kind: 'activation'; closure: EpochClosureSnapshot; now: number };
export interface EpochDecisionJournal {
  version: '14B.decision-journal.1'; initialPlan: string; initialWireHash: string; events: Event[];
}
const hash = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
function keys(value: any, names: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('|') !== [...names].sort().join('|')) throw new Error('invalid journal fields');
}

/** Rebuild state from bounded history, never from cached pending targets or replay hashes.
 * Recorded closure is still host-supplied evidence, not proof of cloud task termination. */
export function replayEpochJournal(value: EpochDecisionJournal) {
  keys(value, ['version', 'initialPlan', 'initialWireHash', 'events']);
  if (value.version !== '14B.decision-journal.1' || !Array.isArray(value.events) || value.events.length > 64
    || JSON.stringify(value).length > 262144) throw new Error('unsupported or oversized decision journal');
  const plan = parseEpochWorkPlan(value.initialPlan, value.initialWireHash);
  let state: EpochDecisionState = { plan, lastSequence: -1, lastDecisionHash: null, pending: null, stopped: false };
  let totalStarts = 0, lastActivationTime = -1;
  const events: Event[] = [];
  for (const event of value.events) {
    if (event?.kind === 'decision') {
      keys(event, ['kind', 'decision']);
      const decision = JSON.parse(canonicalControllerDecision(event.decision)) as ControllerDecision;
      const next = receiveEpochDecision(state, decision);
      if (next === state) throw new Error('duplicate event stored instead of reconciled');
      state = next; events.push({ kind: 'decision', decision });
    } else if (event?.kind === 'activation') {
      keys(event, ['kind', 'closure', 'now']);
      keys(event.closure, ['sourceWireHash', 'terminal', 'totalStarts', 'activeReservations', 'runningTasks']);
      if (event.closure.totalStarts < totalStarts || event.now < lastActivationTime)
        throw new Error('campaign counts or activation clock regressed');
      const closure: EpochClosureSnapshot = { sourceWireHash: event.closure.sourceWireHash, terminal: event.closure.terminal,
        totalStarts: event.closure.totalStarts, activeReservations: event.closure.activeReservations, runningTasks: event.closure.runningTasks };
      state = activateEpochDecision(state, closure, event.now);
      totalStarts = closure.totalStarts; lastActivationTime = event.now;
      events.push({ kind: 'activation', closure, now: event.now });
    } else throw new Error('unknown journal event');
  }
  const journal: EpochDecisionJournal = { version: value.version, initialPlan: value.initialPlan, initialWireHash: value.initialWireHash, events };
  const canonical = JSON.stringify(journal);
  return { journal, state, totalStarts, canonical, journalHash: hash(canonical) };
}

export function parseEpochJournal(text: string, expectedHash: string) {
  if (typeof text !== 'string' || text.length > 262144 || hash(text) !== expectedHash) throw new Error('journal integrity failure');
  const replay = replayEpochJournal(JSON.parse(text));
  if (replay.canonical !== text) throw new Error('noncanonical journal');
  return replay;
}

export function appendEpochDecision(journal: EpochDecisionJournal, decision: ControllerDecision): EpochDecisionJournal {
  const current = replayEpochJournal(journal);
  if (receiveEpochDecision(current.state, decision) === current.state) return current.journal;
  return replayEpochJournal({ ...current.journal, events: [...current.journal.events, { kind: 'decision', decision }] }).journal;
}

export function appendEpochActivation(journal: EpochDecisionJournal, closure: EpochClosureSnapshot, now: number): EpochDecisionJournal {
  return replayEpochJournal({ ...journal, events: [...journal.events, { kind: 'activation', closure, now }] }).journal;
}
