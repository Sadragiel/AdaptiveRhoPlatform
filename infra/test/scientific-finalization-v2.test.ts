import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finalizeScientificStageV2 } from '../lib/scientific-finalization-v2.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
function fixture(stage: 'generation' | 'execution' = 'generation') {
  const id = 'v2-finalize', hash = 'sha256:' + 'a'.repeat(64), calls: string[] = [], abort = new AbortController();
  const ref = (s: any) => ({ stage: s, experiment_id: id, configuration_hash: hash,
    key: scientificWorkKeyV2(id, hash, s) + '/manifest.json', version_id: 'v1', sha256: hash });
  const artifact = ref(stage), body = JSON.stringify({ schema_version: '2.0.0', task_class: stage,
    experiment_id: id, configuration_hash: hash, task_token: 'private-test',
    dependencies: scientificStagesV2.slice(0, scientificStagesV2.indexOf(stage)).map(ref) });
  const state: any = { revision: 1, canonical: 'snapshot', digest: hash, registration: { configurationHash: hash },
    state: { cancelled: false, deadline: 200, attempts: Array.from({ length: stage === 'execution' ? 2 : 1 }, (_, n) => ({
      id: 'attempt' + n, stage, taskArn: 'task' + n, stopped: true })) } };
  let accepted = false, claimed = false;
  const accept = async (...args: any[]) => { calls.push('accept'); await args.at(-1).validate({}, new Map()); accepted = true; };
  const store: any = { inspect: async () => structuredClone(state), inspectWorkflow: async () => { calls.push('workflow'); },
    acceptStageResult: accept, acceptExecutionAggregate: accept,
    claimStageCallback: async () => { assert.ok(accepted); assert.equal(claimed, false); claimed = true; calls.push('claim'); return artifact; } };
  const ports: any = { acceptance: { validatorHash: hash, read: async () => Buffer.from('{}'),
    validate: async () => { calls.push('validate'); } }, observe: async (taskArn: string) => {
      calls.push('observe'); return { taskArn, lastStatus: 'STOPPED', exitCode: 0 }; },
    sendSuccess: async () => { calls.push('send'); } };
  const run = () => finalizeScientificStageV2(store, body, stage, artifact, 'workflow', ports, abort.signal, () => 100);
  return { run, calls, ports, store, state, abort };
}
test('successful stage/aggregate requires observations and validation before durable callback claim', async () => {
  for (const stage of ['generation', 'execution'] as const) { const f = fixture(stage); await f.run();
    assert.deepEqual(f.calls, ['workflow', ...Array(stage === 'execution' ? 2 : 1).fill('observe'), 'accept', 'validate', 'claim', 'send']); }
});
test('foreign/running/failed task or wrong membership refuses before acceptance', async () => {
  for (const kind of ['foreign', 'running', 'failed', 'extra']) { const f = fixture();
    if (kind === 'extra') f.state.state.attempts.push({ ...f.state.state.attempts[0], id: 'extra' });
    else f.ports.observe = async () => ({ taskArn: kind === 'foreign' ? 'foreign' : 'task0',
      lastStatus: kind === 'running' ? 'RUNNING' : 'STOPPED', exitCode: kind === 'failed' ? 1 : 0 });
    await assert.rejects(f.run()); assert.ok(!f.calls.includes('accept')); }
});
test('semantic rejection and uncertain acceptance never claim or send callback', async () => {
  for (const kind of ['semantic', 'uncertain']) { const f = fixture();
    if (kind === 'semantic') f.ports.acceptance.validate = async () => { throw new Error('invalid mathematics'); };
    else f.store.acceptStageResult = async () => { throw new Error('uncertain write'); };
    await assert.rejects(f.run()); assert.ok(!f.calls.includes('claim')); assert.ok(!f.calls.includes('send')); }
});
test('workflow mismatch, snapshot drift and cancellation prevent acceptance', async () => {
  for (const kind of ['workflow', 'drift', 'abort']) { const f = fixture();
    if (kind === 'workflow') f.store.inspectWorkflow = async () => { throw new Error('wrong workflow'); };
    else if (kind === 'abort') f.abort.abort();
    else f.ports.observe = async () => { f.state.revision++; return { taskArn: 'task0', lastStatus: 'STOPPED', exitCode: 0 }; };
    await assert.rejects(f.run()); assert.ok(!f.calls.includes('accept')); }
});
test('callback outcome uncertainty is not retried or exposed as stage success', async () => {
  const f = fixture(); f.ports.sendSuccess = async () => { f.calls.push('send'); throw new Error('private-test'); };
  await assert.rejects(f.run(), /unconfirmed; reconcile/); assert.equal(f.calls.filter(x => x === 'send').length, 1);
});
