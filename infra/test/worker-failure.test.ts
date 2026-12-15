import assert from 'node:assert/strict';
import test from 'node:test';
import { workerFailureRecord, WorkerRunError } from '../lib/cloud-worker-runner.js';
import { BoundedProcessError, classifyChildException, safeFailureDetails } from '../lib/worker-failure.js';
import { runBoundedProcess } from '../lib/scientific-worker.js';
test('worker diagnostics expose only allowlisted stage and code, never secret data', () => {
  const secret = 'DO_NOT_LOG_TOKEN_OR_ACCOUNT';
  const error = Object.assign(new Error(secret), { name: 'AccessDeniedException', response: secret, stack: secret });
  assert.deepEqual(workerFailureRecord(new WorkerRunError('input', error)),
    { event: 'bounded_worker_failed', stage: 'input', code: 'AccessDeniedException' });
  for (const value of [error, new Error(secret), secret, { name: secret, code: secret }, new WorkerRunError(secret)])
    assert.ok(!JSON.stringify(workerFailureRecord(value)).includes(secret));
  assert.deepEqual(workerFailureRecord(new WorkerRunError('execute', new BoundedProcessError('exit', 7))),
    { event: 'bounded_worker_failed', stage: 'execute', code: 'process-exit', exitCode: 7 });
});
test('real subprocess failure keeps exit code but drops stdout and stderr', async () => {
  await assert.rejects(runBoundedProcess({ executable: process.execPath, cwd: process.cwd(),
    args: ['-e', 'console.error("DO_NOT_LOG_SECRET"); process.exit(7)'],
    timeoutMilliseconds: 5000, signal: new AbortController().signal }), error => {
    assert.ok(error instanceof BoundedProcessError); assert.equal(error.exitCode, 7);
    assert.ok(!JSON.stringify(error).includes('DO_NOT_LOG_SECRET')); return true;
  });
});

test('child home is task workspace, not inherited operator home', async () => {
  await runBoundedProcess({ executable: process.execPath, cwd: process.cwd(),
    args: ['-e', 'require("node:assert/strict").equal(process.env.HOME,process.cwd());require("node:assert/strict").equal(process.env.AWS_ACCESS_KEY_ID,undefined)'],
    timeoutMilliseconds: 5000, signal: new AbortController().signal });
});
test('signal and exception classification are closed vocabularies', () => {
  const secret = 'SECRET_TOKEN';
  assert.equal(classifyChildException(`Unhandled exception. System.IO.IOException: ${secret}`), 'System.IO.IOException');
  assert.equal(classifyChildException(`Unhandled exception. Amazon.Runtime.AmazonServiceException: ${secret}`), 'Amazon.Runtime.AmazonServiceException');
  assert.deepEqual(safeFailureDetails(new BoundedProcessError('exit', undefined, 'SIGABRT', 'Amazon.Runtime.AmazonServiceException')),
    { code: 'process-exit', signal: 'SIGABRT', childException: 'Amazon.Runtime.AmazonServiceException' });
  assert.equal(classifyChildException(`Unhandled exception. ${secret}: detail`), undefined);
  assert.deepEqual(safeFailureDetails(new BoundedProcessError('exit', undefined, 'SIGABRT', 'System.IO.IOException')),
    { code: 'process-exit', signal: 'SIGABRT', childException: 'System.IO.IOException' });
  assert.deepEqual(safeFailureDetails(new BoundedProcessError('exit', undefined, secret, secret)), { code: 'process-exit' });
});
test('real stderr classification survives chunks without exposing message', async () => {
  await assert.rejects(runBoundedProcess({ executable: process.execPath, cwd: process.cwd(),
    args: ['-e', 'process.stderr.write("Unhandled exception. System.IO.");setTimeout(()=>{process.stderr.write("IOException: SECRET_TOKEN");process.exit(7)},20)'],
    timeoutMilliseconds: 5000, signal: new AbortController().signal }), error => {
    assert.ok(error instanceof BoundedProcessError);
    assert.equal(error.childException, 'System.IO.IOException');
    assert.ok(!JSON.stringify(error).includes('SECRET_TOKEN')); return true;
  });
});
