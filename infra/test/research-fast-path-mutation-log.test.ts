import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {ResearchFastPathMutationLog, executeResearchFastPathMutation} from '../scripts/support/research-fast-path-mutation-log.js';

const root = resolve(__dirname, '../../artifacts/research-fast-path/20261009-simplified-path');
const campaign = 'v2-adaptive-e2e-20261009125600';
const first = {operationId: 'fund-launch', target: 'arn:aws:dynamodb:us-east-1:000000000000:table/campaign',
  requestHash: `sha256:${'a'.repeat(64)}`};
const second = {operationId: 'start-parent', target: 'arn:aws:states:us-east-1:000000000000:stateMachine:parent',
  requestHash: `sha256:${'b'.repeat(64)}`};
const observed = `sha256:${'c'.repeat(64)}`;

function withLedger(run: (log: ResearchFastPathMutationLog, directory: string) => void) {
  const directory = mkdtempSync(join(root, 'mutation-ledger-test-'));
  try {
    const log = new ResearchFastPathMutationLog(directory, campaign);
    log.beginSession();
    try {run(log, directory);} finally {log.endSession();}
  } finally {
    assert(directory.startsWith(root + '\\') || directory.startsWith(root + '/'));
    rmSync(directory, {recursive: true});
  }
}

test('pre-write and post-write/pre-ACK interruptions fence funding and parent start', () => withLedger(log => {
  assert.equal(log.status(first), 'absent');
  log.claim(first, 10);
  assert.equal(log.status(first), 'unresolved');
  assert.throws(() => log.claim(first, 11), /already recorded/);
  assert.throws(() => log.claim(second, 11), /unresolved prior mutation/);
  log.recordResponse(first, 12, 'UNKNOWN');
  assert.equal(log.status(first), 'unresolved');
  assert.throws(() => log.claim(second, 13), /unresolved prior mutation/);
  log.reconcileReadback(first, 14, observed, true);
  assert.equal(log.status(first), 'complete');
  log.claim(second, 15);
  assert.equal(log.status(second), 'unresolved');
  log.recordResponse(second, 16, 'request-123');
  log.reconcileReadback(second, 17, observed, true);
  assert.equal(log.status(second), 'complete');
  assert.throws(() => log.claim(second, 18), /already recorded/);
}));

test('one active process and immutable request identity are required', () => withLedger((log, directory) => {
  const competing = new ResearchFastPathMutationLog(directory, campaign);
  assert.throws(() => competing.beginSession(), /EEXIST/);
  log.claim(first, 10);
  assert.throws(() => log.status({...first, requestHash: second.requestHash}));
  assert.throws(() => log.recordResponse({...first, target: 'different'}, 11, 'request-123'));
  assert.throws(() => log.reconcileReadback(first, 12, 'invalid', true));
  assert.equal(log.status(first), 'unresolved');
}));

test('readback completion survives a normal process boundary without resending', () => {
  const directory = mkdtempSync(join(root, 'mutation-ledger-test-'));
  try {
    const firstProcess = new ResearchFastPathMutationLog(directory, campaign);
    firstProcess.beginSession();
    firstProcess.claim(first, 10);
    firstProcess.reconcileReadback(first, 11, observed, true);
    firstProcess.endSession();
    const resumed = new ResearchFastPathMutationLog(directory, campaign);
    resumed.beginSession();
    try {
      assert.equal(resumed.status(first), 'complete');
      assert.throws(() => resumed.claim(first, 12), /already recorded/);
      resumed.claim(second, 13);
    } finally {resumed.endSession();}
  } finally {
    assert(directory.startsWith(root + '\\') || directory.startsWith(root + '/'));
    rmSync(directory, {recursive: true});
  }
});

test('thin adapter bridge performs one funding call and adopts its verified result after restart', async () => {
  const directory = mkdtempSync(join(root, 'mutation-ledger-test-'));
  let calls = 0;
  try {
    const ports = {preflight: async () => {}, mutate: async () => {calls++; return {requestId: 'request-123'};},
      readback: async () => ({observedHash: observed, confirmed: true as const})};
    const initial = new ResearchFastPathMutationLog(directory, campaign);
    initial.beginSession();
    try {assert.equal((await executeResearchFastPathMutation(initial, first, ports, () => 10)).status, 'completed');}
    finally {initial.endSession();}
    const resumed = new ResearchFastPathMutationLog(directory, campaign);
    resumed.beginSession();
    try {assert.equal((await executeResearchFastPathMutation(resumed, first, ports, () => 11)).status, 'adopted');}
    finally {resumed.endSession();}
    assert.equal(calls, 1, 'funding resent after terminal readback');
  } finally {
    assert(directory.startsWith(root + '\\') || directory.startsWith(root + '/'));
    rmSync(directory, {recursive: true});
  }
});

test('network uncertainty fences parent start until separate read-only reconciliation', async () => {
  const directory = mkdtempSync(join(root, 'mutation-ledger-test-'));
  let calls = 0;
  try {
    const log = new ResearchFastPathMutationLog(directory, campaign);
    log.beginSession();
    try {
      const ports = {preflight: async () => {}, mutate: async (): Promise<{requestId: string}> => {
        calls++; throw Error('network timeout');},
        readback: async () => ({observedHash: observed, confirmed: true as const})};
      await assert.rejects(executeResearchFastPathMutation(log, second, ports, () => 10), /network timeout/);
      await assert.rejects(executeResearchFastPathMutation(log, second, ports, () => 11), /unresolved mutation/);
      assert.equal(calls, 1);
      log.reconcileReadback(second, 12, observed, true);
      assert.equal((await executeResearchFastPathMutation(log, second, ports, () => 13)).status, 'adopted');
      assert.equal(calls, 1, 'parent workflow start repeated');
    } finally {log.endSession();}
  } finally {
    assert(directory.startsWith(root + '\\') || directory.startsWith(root + '/'));
    rmSync(directory, {recursive: true});
  }
});

test('terminal parent result is adopted after process restart without a second start', async () => {
  const directory = mkdtempSync(join(root, 'mutation-ledger-test-'));
  let starts = 0;
  const terminalHash = `sha256:${'d'.repeat(64)}`;
  try {
    const ports = {preflight: async () => {}, mutate: async () => {
      starts++; return {requestId: 'start-request-123'};
    }, readback: async () => ({observedHash: terminalHash, confirmed: true as const})};
    const firstProcess = new ResearchFastPathMutationLog(directory, campaign);
    firstProcess.beginSession();
    try {
      assert.equal((await executeResearchFastPathMutation(firstProcess, second, ports, () => 20)).status, 'completed');
    } finally {firstProcess.endSession();}
    const resumed = new ResearchFastPathMutationLog(directory, campaign);
    resumed.beginSession();
    try {
      assert.equal((await executeResearchFastPathMutation(resumed, second, ports, () => 21)).status, 'adopted');
      await assert.rejects(executeResearchFastPathMutation(resumed, second, {
        ...ports, readback: async () => ({observedHash: observed, confirmed: true as const}),
      }, () => 22), /completed mutation drift/);
    } finally {resumed.endSession();}
    assert.equal(starts, 1, 'terminal workflow result caused a second StartExecution');
  } finally {
    assert(directory.startsWith(root + '\\') || directory.startsWith(root + '/'));
    rmSync(directory, {recursive: true});
  }
});
