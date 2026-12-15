import assert from 'node:assert/strict';
import test from 'node:test';
import { InterruptionReadiness, readyForInterruption } from '../lib/interruption-readiness.js';
const scope = { work: { experimentId: 'step14b-interrupt-ready-test', taskClass: 'execution' as const,
  configurationHash: `sha256:${'a'.repeat(64)}` }, specSha256: `sha256:${'b'.repeat(64)}` };
const owner = '11111111-1111-4111-8111-111111111111';
test('readiness transaction binds active config, initial lease and immutable record', async () => {
  const calls: any[] = []; const adapter = new InterruptionReadiness({ async send(c) { calls.push(c); return {}; } });
  await adapter.publish(scope, { owner, fence: 1 }, 1000, 1120);
  const t = calls[0].input.TransactItems;
  assert.equal(t.length, 3); assert.equal(t[0].ConditionCheck.ExpressionAttributeValues[':hash'], scope.work.configurationHash);
  assert.match(t[1].ConditionCheck.Key.sk, /#PARTITION#0$/);
  assert.match(t[1].ConditionCheck.ConditionExpression, /fence = :one AND lease_expires > :now/);
  assert.equal(t[2].Put.ConditionExpression, 'attribute_not_exists(pk)');
});
test('invalid fence/window and uncertain mutation never retry', async () => {
  let calls = 0; const adapter = new InterruptionReadiness({ async send() { calls++; throw new Error('AccessDenied'); } });
  await assert.rejects(adapter.publish(scope, { owner, fence: 2 }, 1000, 1100));
  await assert.rejects(adapter.publish(scope, { owner, fence: 1 }, 1000, 1121)); assert.equal(calls, 0);
  await assert.rejects(adapter.publish(scope, { owner, fence: 1 }, 1000, 1120), /AccessDenied/); assert.equal(calls, 1);
});
test('stale readiness, replacement, expired lease and wrong spec never permit interruption', () => {
  const r = { owner, fence: 1, spec_sha256: scope.specSha256, ready_at: 1000, window_end: 1120 };
  const l = { owner, fence: 1, status: 'RUNNING', lease_expires: 1060 };
  assert.equal(readyForInterruption(r, l, 1001, scope.specSha256), true);
  for (const modified of [{...l,fence:2},{...l,owner:'other'},{...l,status:'COMPLETE'},{...l,lease_expires:1001}])
    assert.equal(readyForInterruption(r, modified, 1001, scope.specSha256), false);
  assert.equal(readyForInterruption(r, l, 999, scope.specSha256), false);
  assert.equal(readyForInterruption(r, {...l,lease_expires:1200}, 1105, scope.specSha256), false);
  assert.equal(readyForInterruption(r, l, 1001, 'wrong'), false);
});
