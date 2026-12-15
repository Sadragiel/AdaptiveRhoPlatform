import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, lstat, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';
import { DeliveryInvocationIntent } from './delivery-intent.js';
import { invokeDeliveryOnce } from './delivery-invoke.js';
import { collectDeliveryReceipts } from './delivery-monitor.js';
import { executionSmokeQueueUrl } from '../../lib/execution-smoke-route.js';

export type DeliveryCliRunner = (args: string[]) => Promise<string>;
/** No shell, pagination/retries disabled; raw subprocess errors never escape. */
export const deliveryCliRunner: DeliveryCliRunner = async args => {
  try {
    return (await promisify(execFile)('aws', args, { timeout: 80000, maxBuffer: 2 * 1024 * 1024,
      windowsHide: true, env: { ...process.env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off' } })).stdout;
  } catch { throw new Error('Delivery AWS request failed or uncertain; do not retry mutations'); }
};
const flags = ['--profile', 'adaptive-rho-deploy', '--region', 'us-east-1', '--output', 'json',
  '--no-cli-pager', '--no-paginate', '--cli-connect-timeout', '3', '--cli-read-timeout', '70'];
export interface DeliveryHelperApproval { accountId: string; planHash: string; codeSha256: string }

/** Reads only non-token configuration. Approval is an explicit input, not inferred
 * from possession of credentials. SDK/CLI runtime clients are not made on import.
 */
export async function verifyDeliveryHelper(plan: DeliveryProbePlan, approval: DeliveryHelperApproval,
  run: DeliveryCliRunner = deliveryCliRunner): Promise<void> {
  assert.equal(approval.planHash, probePlanHash(plan));
  assert.match(approval.accountId, /^[0-9]{12}$/);
  assert.match(approval.codeSha256, /^[A-Za-z0-9+/]{43}=$/);
  const identity = JSON.parse(await run(['sts', 'get-caller-identity', ...flags]));
  assert.equal(identity.Account, approval.accountId);
  assert.equal(identity.Arn, identity.Arn?.match(new RegExp(
    `^arn:aws:sts::${approval.accountId}:assumed-role/AdaptiveRhoPlatformDeploymentRole/[^/]+$`))?.[0]);
  assert.equal(typeof identity.Arn, 'string');
  const cfg = JSON.parse(await run(['lambda', 'get-function-configuration', '--function-name',
    'adaptive-rho-dev-delivery-probe', ...flags]));
  assert.equal(cfg.FunctionArn, `arn:aws:lambda:us-east-1:${approval.accountId}:function:adaptive-rho-dev-delivery-probe`);
  assert.equal(cfg.CodeSha256, approval.codeSha256);
  assert.equal(cfg.State, 'Active'); assert.equal(cfg.LastUpdateStatus, 'Successful');
  assert.equal(cfg.Runtime, 'nodejs22.x'); assert.equal(cfg.Timeout, 60); assert.equal(cfg.MemorySize, 256);
  assert.equal(cfg.Role, `arn:aws:iam::${approval.accountId}:role/adaptive-rho-dev-delivery-probe`);
  assert.deepEqual(JSON.parse(cfg.Environment?.Variables?.DELIVERY_PROBE_PLAN), plan);
  assert.equal(cfg.Environment.Variables.DELIVERY_PROBE_QUEUE,
    executionSmokeQueueUrl(approval.accountId));
  const concurrency = JSON.parse(await run(['lambda', 'get-function-concurrency', '--function-name',
    'adaptive-rho-dev-delivery-probe', ...flags]));
  assert.equal(concurrency.ReservedConcurrentExecutions, 1);
}

/** Durable intent precedes exactly one Invoke call. No callback token is read.
 * On Windows the CLI needs a payload output path: use a newly owned directory,
 * bounded regular file and exact-file cleanup, never recursive deletion.
 */
export async function invokeApprovedDeliveryHelper(plan: DeliveryProbePlan, intent: DeliveryInvocationIntent,
  approval: DeliveryHelperApproval, clock: () => number, run: DeliveryCliRunner = deliveryCliRunner) {
  if (await intent.exists()) throw new Error('Invocation intent already exists; resume read-only');
  const fresh = () => { const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= plan.expiresAt || plan.expiresAt - now > 3600)
      throw new Error('Invalid or expired helper invocation window'); };
  fresh(); await verifyDeliveryHelper(plan, approval, run); fresh();
  return invokeDeliveryOnce(plan, intent, async request => {
    const directory = await mkdtemp(join(tmpdir(), 'adaptive-rho-delivery-response-'));
    const output = join(directory, 'response.json');
    try {
      fresh();
      const result = JSON.parse(await run(['lambda', 'invoke', '--function-name', request.functionName,
        '--invocation-type', request.invocationType, '--log-type', request.logType,
        '--cli-binary-format', 'raw-in-base64-out', '--payload', request.payload, ...flags, output]));
      const stat = await lstat(output);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024) throw new Error('Invalid helper response file');
      return { statusCode: result.StatusCode, functionError: result.FunctionError, payload: await readFile(output, 'utf8') };
    } finally {
      // Only the exact file in our new directory; unexpected content is preserved.
      try { await unlink(output); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Response cleanup failed'); }
      try { await rmdir(directory); } catch { throw new Error('Response directory cleanup failed'); }
    }
  }, clock, approval.planHash);
}

export async function readDeliveryLogEvidence(startTime: number, endTime: number,
  run: DeliveryCliRunner = deliveryCliRunner): Promise<string[]> {
  return collectDeliveryReceipts(async r => {
    const args = ['logs', 'filter-log-events', '--log-group-name', r.logGroupName,
      '--start-time', String(r.startTime), '--end-time', String(r.endTime),
      '--filter-pattern', r.filterPattern, '--limit', String(r.limit), ...flags];
    if (r.nextToken) args.push('--next-token', r.nextToken);
    return JSON.parse(await run(args));
  }, startTime, endTime);
}
