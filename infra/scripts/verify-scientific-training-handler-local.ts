import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { scientificTrainingHandlerV2 } from '../lib/scientific-training-handler-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';

// Explicit local integration: real existing fixture, new private workspace, no AWS.
async function main() {
const root = resolve('..'), python = join(root, '.venv', 'Scripts', 'python.exe');
const source = join(root, 'python');
const prepare = `import sys,runpy;sys.path.insert(0,sys.argv[1]);sys.argv=[sys.argv[2],'--prepare-only'];runpy.run_path(sys.argv[0],run_name='__main__')`;
const env: NodeJS.ProcessEnv = {};
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
const workspace = execFileSync(python, ['-I', '-c', prepare, source, join(root, 'scripts', 'verify-step14b-training-worker-local.py')],
  { cwd: root, env, timeout: 30000, encoding: 'utf8', windowsHide: true }).trim();
const config = join(workspace, 'training.json');
const runtime = { python, pythonSource: source, timeoutMilliseconds: 90000 };
await assert.rejects(scientificTrainingHandlerV2(runtime, 'wrong-experiment')(workspace, new AbortController().signal, config), /experiment mismatch/);
const handler = scientificTrainingHandlerV2(runtime, 'v2-portable-training');
const result = await handler(workspace, new AbortController().signal, config);
assert.equal(result.receipt.validation.seeds, 3);
const model = join(result.directory, 'accepted-model.onnx');
assert.equal(contentHash(await readFile(model)), result.receipt.model_sha256);
await assert.rejects(handler(workspace, new AbortController().signal, config));
assert.equal(contentHash(await readFile(model)), result.receipt.model_sha256);
await writeFile(join(workspace, 'handler-verification.json'), JSON.stringify({ files: result.files,
  receipt: result.receipt, replay_refused: true, identity_mismatch_refused: true, aws_calls: 0 }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ workspace, files: result.files.length, seeds: 3, replay_refused: true, aws_calls: 0 }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
