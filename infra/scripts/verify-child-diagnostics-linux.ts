import assert from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { runBoundedProcess, executionHandler } from '../lib/scientific-worker.js';
import { workerFailureRecord, WorkerRunError } from '../lib/cloud-worker-runner.js';
async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid?.(), 65532);
  const runtime = JSON.parse(await readFile('/app/runtime.json', 'utf8'));
  const observed: unknown[] = [];
  async function fails(executable: string, args: string[], expected: object) {
    await assert.rejects(runBoundedProcess({ executable, args, cwd: '/tmp',
      timeoutMilliseconds: 15000, signal: new AbortController().signal }), error => {
      const record = workerFailureRecord(new WorkerRunError('execute', error));
      // Closed-vocabulary record only, useful when a regression exposes a
      // different underlying exception. Never print raw child stderr.
      console.log(JSON.stringify(record));
      assert.deepEqual(record, { event: 'bounded_worker_failed', stage: 'execute', ...expected });
      assert.ok(!JSON.stringify(record).includes('SECRET_SENTINEL'));
      observed.push(record); return true;
    });
  }
  await fails(process.execPath, ['-e', 'console.error("SECRET_SENTINEL");process.kill(process.pid,"SIGTERM")'],
    { code: 'process-exit', signal: 'SIGTERM' });
  // Deliberately read-only fixture causes a real unhandled .NET I/O exception.
  // This is a diagnostic fixture, NOT a reproduction of the AWS root cause.
  await fails('/usr/share/dotnet/dotnet', ['/app/worker/AdaptiveRho.Worker.dll', 'run',
    '/fixture/run.json', '--workspace', '/fixture', '--timeout-seconds', '10'],
    { code: 'process-exit', signal: 'SIGABRT', childException: 'System.IO.IOException' });
  await cp('/fixture', '/tmp/aws-fixture', { recursive: true });
  const awsArgs = ['/app/worker/AdaptiveRho.Worker.dll', 'run-shared', '/tmp/aws-fixture/run.json',
    '--workspace', '/tmp/aws-fixture', '--timeout-seconds', '10', '--partition-index', '0',
    '--partition-count', '2', '--code-revision', runtime.code_revision, '--dynamodb', 'aws'];
  // Never inherit an operator's actual credential URI into these fault fixtures.
  assert.equal(process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI, undefined);
  await fails('/usr/share/dotnet/dotnet', awsArgs, { code: 'process-credentials' });
  process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI = 'https://invalid.example/SECRET_SENTINEL';
  try { await fails('/usr/share/dotnet/dotnet', awsArgs, { code: 'process-credentials' }); }
  finally { delete process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI; }
  process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI = '/v2/credentials/00000000-0000-0000-0000-000000000000';
  try {
    await fails('/usr/share/dotnet/dotnet', awsArgs,
      { code: 'process-exit', signal: 'SIGABRT', childException: 'Amazon.Runtime.AmazonServiceException' });
  } finally { delete process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI; }
  const input = await readFile('/input/bundle.json'); const b = JSON.parse(input.toString());
  const result = await executionHandler({ dotnetPath: '/usr/share/dotnet/dotnet',
    workerDll: '/app/worker/AdaptiveRho.Worker.dll', workerDllSha256: runtime.worker_dll_sha256,
    codeRevision: runtime.code_revision, workspaceRoot: '/tmp/success', timeoutSeconds: 60 })(input,
    { experimentId: b.experiment_id, configurationHash: b.configuration_hash, taskClass: 'execution' },
    new AbortController().signal);
  const bundle = JSON.parse(Buffer.from(result).toString());
  const answer = JSON.parse(Buffer.from(bundle.files['result.json'].base64, 'base64').toString());
  assert.equal(answer.verified, true); assert.equal(answer.discrete_log, '203');
  await writeFile('/output/result-bundle.json', result, { flag: 'wx' });
  await writeFile('/output/evidence.json', JSON.stringify({ status: 'passed', aws_calls: false,
    network: 'none', non_root: true, failures: observed, verified_discrete_log: '203',
    limitation: 'Local verifier overlay; synthetic unavailable credential endpoint, not live AWS root-cause proof.' }, null, 2), { flag: 'wx' });
  console.log('LINUX_CHILD_DIAGNOSTICS_PASS');
}
main().catch(() => { console.error('LINUX_CHILD_DIAGNOSTICS_FAILED'); process.exitCode = 1; });
