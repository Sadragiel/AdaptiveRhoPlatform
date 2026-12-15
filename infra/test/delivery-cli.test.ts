import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invokeApprovedDeliveryHelper, verifyDeliveryHelper, readDeliveryLogEvidence } from '../scripts/support/delivery-cli.js';
import { DeliveryInvocationIntent } from '../scripts/support/delivery-intent.js';
import { DeliveryProbePlan, probePlanHash } from '../lib/delivery-probe.js';
const plan: DeliveryProbePlan = { version: '14B.delivery.1', experimentId: 'step14b-delivery-20990101-local001',
  configurationHash: `sha256:${'a'.repeat(64)}`, imageDigest: `sha256:${'b'.repeat(64)}`, expiresAt: 2000 };
const approval = { accountId: '000000000000', planHash: probePlanHash(plan), codeSha256: `${'a'.repeat(43)}=` };
const cfg = () => ({ FunctionArn: 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-delivery-probe',
  CodeSha256: approval.codeSha256, State: 'Active', LastUpdateStatus: 'Successful', Runtime: 'nodejs22.x',
  Timeout: 60, MemorySize: 256, Role: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-delivery-probe',
  Environment: { Variables: { DELIVERY_PROBE_PLAN: JSON.stringify(plan),
    DELIVERY_PROBE_QUEUE: 'https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-execution-smoke' } } });
function reader(args: string[]) {
  if (args[0] === 'sts') return { Account: approval.accountId,
    Arn: 'arn:aws:sts::000000000000:assumed-role/AdaptiveRhoPlatformDeploymentRole/test' };
  if (args[1] === 'get-function-configuration') return cfg();
  if (args[1] === 'get-function-concurrency') return { ReservedConcurrentExecutions: 1 };
  throw new Error('Unexpected command');
}
async function isolated(fn: (intent: DeliveryInvocationIntent) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'adaptive-rho-delivery-cli-test-'));
  try { await fn(new DeliveryInvocationIntent(dir, plan)); }
  finally { for (const name of await readdir(dir)) await unlink(join(dir, name)); await rmdir(dir); }
}
test('helper preflight is read-only and checks deployment pins', async () => {
  const calls: string[][] = [];
  await verifyDeliveryHelper(plan, approval, async args => { calls.push(args); return JSON.stringify(reader(args)); });
  assert.deepEqual(calls.map(a => a[1]), ['get-caller-identity','get-function-configuration','get-function-concurrency']);
});
test('wrong account, hash, plan or concurrency refuses preflight', async () => {
  for (const kind of ['account','hash','plan','concurrency','research-queue']) {
    await assert.rejects(verifyDeliveryHelper(plan, approval, async args => {
      const value: any = reader(args);
      if (kind === 'account' && args[0] === 'sts') value.Account = '111111111111';
      if (args[1] === 'get-function-configuration') {
        if (kind === 'research-queue') value.Environment.Variables.DELIVERY_PROBE_QUEUE = 'https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-execution';
        if (kind === 'hash') value.CodeSha256 = `${'b'.repeat(43)}=`;
        if (kind === 'plan') value.Environment.Variables.DELIVERY_PROBE_PLAN = JSON.stringify({ ...plan, expiresAt: 2100 });
      }
      if (kind === 'concurrency' && args[1] === 'get-function-concurrency') value.ReservedConcurrentExecutions = 2;
      return JSON.stringify(value);
    }));
  }
});
test('CLI invoke uses durable intent, fixed target and plan-hash-only payload', async () => isolated(async intent => {
  let invokes = 0;
  const run = async (args: string[]) => {
    if (args[1] !== 'invoke') return JSON.stringify(reader(args));
    invokes++; assert.equal(await intent.exists(), true);
    assert.equal(args[args.indexOf('--function-name') + 1], 'adaptive-rho-dev-delivery-probe');
    assert.deepEqual(JSON.parse(args[args.indexOf('--payload') + 1]), { planHash: approval.planHash });
    await writeFile(args.at(-1)!, '{"status":"sent","acknowledged":3}', { flag: 'wx' });
    return '{"StatusCode":200}';
  };
  assert.equal(await invokeApprovedDeliveryHelper(plan, intent, approval, () => 1000, run), 'sent');
  await assert.rejects(invokeApprovedDeliveryHelper(plan, intent, approval, () => 1000, run), /resume read-only/);
  assert.equal(invokes, 1);
}));
test('uncertain network call is never automatically repeated', async () => isolated(async intent => {
  let calls = 0;
  await assert.rejects(invokeApprovedDeliveryHelper(plan, intent, approval, () => 1000, async args => {
    if (args[1] !== 'invoke') return JSON.stringify(reader(args));
    calls++; throw new Error('lost response');
  }), /lost response/);
  assert.equal(calls, 1); assert.equal(await intent.exists(), true);
}));
test('expired plan makes no AWS calls or intent', async () => isolated(async intent => {
  await assert.rejects(invokeApprovedDeliveryHelper(plan, intent, approval, () => 2000, async () => { assert.fail('AWS forbidden'); }), /expired/);
  assert.equal(await intent.exists(), false);
}));
test('log adapter has fixed group and bounded explicit pagination', async () => {
  let calls = 0;
  assert.deepEqual(await readDeliveryLogEvidence(1000, 2000, async args => {
    calls++; assert.equal(args[1], 'filter-log-events');
    assert.equal(args[args.indexOf('--log-group-name')+1], '/adaptive-rho/dev/execution-coordinator');
    assert.ok(args.includes('--no-paginate'));
    if (calls === 1) return '{"events":[],"nextToken":"next"}';
    assert.equal(args[args.indexOf('--next-token')+1], 'next'); return '{"events":[]}';
  }), []); assert.equal(calls, 2);
});
