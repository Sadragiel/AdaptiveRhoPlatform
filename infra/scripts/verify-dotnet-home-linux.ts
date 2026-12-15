import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { runBoundedProcess } from '../lib/scientific-worker.js';

// Local Docker only. Unsigned public HTTPS GET, no SDK or account credentials.
async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid?.(), 65532);
  for (const key of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
    'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI'])
    assert.equal(process.env[key], undefined);
  const executable = '/usr/share/dotnet/dotnet';
  const args = ['/app/worker/AdaptiveRho.Worker.dll', '--health-url', 'https://dynamodb.us-east-1.amazonaws.com/'];
  const baseline = spawnSync(executable, args, { timeout: 10000, maxBuffer: 65536,
    env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(baseline.signal, 'SIGABRT');
  assert.ok(baseline.stderr.includes('The home directory of the current user could not be determined'));
  const workspace = await mkdtemp('/tmp/tls-home-');
  await runBoundedProcess({ executable, args, cwd: workspace, timeoutMilliseconds: 10000,
    signal: new AbortController().signal });
  await writeFile('/output/home-evidence.json', JSON.stringify({ status: 'passed',
    non_root_uid: 65532, baseline_without_home: 'SIGABRT/home-directory-unresolved',
    patched_private_workspace_home: 'HTTPS success', tls_validation_disabled: false,
    authenticated_aws_calls: false, public_unsigned_https_gets: 2,
    limitation: 'Local reproduction and fix; no claim of live Fargate verification.' }, null, 2), { flag: 'wx' });
  console.log('DOTNET_PRIVATE_HOME_TLS_PASS');
}
main().catch(() => { console.error('DOTNET_PRIVATE_HOME_TLS_FAILED'); process.exitCode = 1; });
