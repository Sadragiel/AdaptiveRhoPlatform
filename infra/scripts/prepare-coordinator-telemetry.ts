import { build } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { contentHash } from '../lib/cloud-worker-contract.js';
import assert from 'node:assert/strict';

// Local code package only. A future change set MUST change only Coordinator.Code.
async function main() {
  assert.equal(process.argv.length, 2);
  const root = resolve(__dirname, '../..'), output = join(root, 'artifacts/step14b', `coordinator-telemetry-${randomUUID()}`);
  await mkdir(output);
  await build({ entryPoints: [join(root, 'infra/lambda/execution-coordinator-handler.ts')],
    outfile: join(output, 'index.js'), bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: false });
  const sources = ['infra/lambda/execution-coordinator-handler.ts', 'infra/lib/coordinator-delivery.ts',
    'infra/lib/execution-coordinator.ts', 'infra/lib/coordinator-runtime.ts'];
  const manifest = { status: 'LOCAL_CODE_ONLY_PROPOSAL_NOT_DEPLOYMENT_AUTHORIZATION',
    stack: 'AdaptiveRhoPlatform-dev-ExecutionPlane', logical_id: 'CoordinatorAD296816',
    function_name: 'adaptive-rho-dev-execution-coordinator', allowed_property_change: 'Code',
    bundle_sha256: contentHash(await readFile(join(output, 'index.js'))),
    sources: await Promise.all(sources.map(async path => ({ path, sha256: contentHash(await readFile(join(root, path))) }))),
    forbidden: ['role or IAM changes', 'worker task/image changes', 'environment changes', 'other resource changes', 'function invocation', 'experiment submission'] };
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, ...manifest }));
}
main().catch(() => { console.error('Telemetry packaging failed; preserve partial output.'); process.exitCode = 1; });
