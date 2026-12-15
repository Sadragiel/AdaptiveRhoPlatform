import test from 'node:test';
import assert from 'node:assert/strict';
import { invokeScientificValidatorV2 } from '../lib/scientific-validator-invocation-v2.js';

function fixture() {
  const pin = { functionArn: 'arn:aws:lambda:us-east-1:000000000000:function:validator:7', codeHash: `sha256:${'a'.repeat(64)}` };
  const controller = new AbortController(); let checks = 0; let calls = 0; let now = 10;
  const ports = { async checkState() { checks++; }, async invoke(input: any) {
    calls++; assert.equal(input.FunctionName, pin.functionArn); assert.equal(input.InvocationType, 'RequestResponse');
    const r = JSON.parse(Buffer.from(input.Payload).toString());
    assert.equal(Buffer.from(r.contract_base64, 'base64').toString(), '{"stage":"generation"}');
    return { StatusCode: 200, ExecutedVersion: '7', Payload: Buffer.from(JSON.stringify({
      schema_version: '2.0.0', request_hash: r.request_hash, code_hash: r.code_hash, verdict: 'accepted' })) };
  } };
  return { pin, ports, controller, run: () => invokeScientificValidatorV2(Buffer.from('{"stage":"generation"}'), pin,
    20, ports, controller.signal, () => now), checks: () => checks, calls: () => calls, expire: () => { now = 20; } };
}
test('pinned synchronous verdict with trusted state checks on both sides', async () => {
  const f = fixture(); await f.run(); assert.equal(f.calls(), 1); assert.equal(f.checks(), 2);
});
for (const field of ['StatusCode', 'FunctionError', 'ExecutedVersion', 'Payload']) {
  test(`fails closed on ${field}`, async () => {
    const f = fixture(); const invoke = f.ports.invoke;
    f.ports.invoke = async input => ({ ...await invoke(input), [field]:
      field === 'StatusCode' ? 202 : field === 'Payload' ? Buffer.from('{}') : 'wrong' });
    await assert.rejects(f.run()); assert.equal(f.calls(), 1); assert.equal(f.checks(), 1);
  });
}
test('rejects aliases and unqualified functions before invocation', async () => {
  for (const suffix of [':latest', ':$LATEST', '', ':0']) {
    const f = fixture(); f.pin.functionArn = f.pin.functionArn.replace(':7', suffix);
    await assert.rejects(f.run()); assert.equal(f.calls(), 0);
  }
});
test('expired or aborted requests never invoke', async () => {
  const f = fixture(); f.expire(); await assert.rejects(f.run()); assert.equal(f.calls(), 0);
  const g = fixture(); g.controller.abort(); await assert.rejects(g.run()); assert.equal(g.calls(), 0);
});
test('state change after invoke blocks success', async () => {
  const f = fixture(); let checks = 0;
  f.ports.checkState = async () => { if (++checks === 2) throw new Error('revision changed'); };
  await assert.rejects(f.run(), /revision changed/); assert.equal(f.calls(), 1);
});
test('uncertain invocation is not retried', async () => {
  const f = fixture(); let calls = 0;
  f.ports.invoke = async () => { calls++; throw new Error('network outcome unknown'); };
  await assert.rejects(f.run(), /unknown/); assert.equal(calls, 1);
});
test('deadline crossing during invocation blocks acceptance', async () => {
  const f = fixture(); const invoke = f.ports.invoke;
  f.ports.invoke = async input => { const result = await invoke(input); f.expire(); return result; };
  await assert.rejects(f.run(), /deadline/);
});
