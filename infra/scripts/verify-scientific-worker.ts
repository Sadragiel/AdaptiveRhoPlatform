import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { contentHash, parseWorkMessage, workKey } from '../lib/cloud-worker-contract.js';
import { executionHandler } from '../lib/scientific-worker.js';
import { processDelivery, WorkerPorts } from '../lib/cloud-worker-runner.js';

async function main() {
const [dll, dotnet, revision] = process.argv.slice(2);
if (!dll || !dotnet || !/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Usage: verifier <absolute dll> <absolute dotnet> <revision>');
const root = resolve('..');
await mkdir(join(root, 'artifacts/step14a'), { recursive: true });
const output = await mkdtemp(join(root, 'artifacts/step14a/scientific-'));
const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
const configurationHash = JSON.parse(policy.toString()).configuration_hash;
const experimentId = 'step14a-scientific-worker';
const bundle = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: experimentId,
  configuration_hash: configurationHash, code_revision: revision,
  context: { base64: context.toString('base64'), sha256: contentHash(context) },
  policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
  settings: { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 } }));
const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution',
  task_token: 'local-test-token', experiment_id: experimentId,
  input: { experiment_id: experimentId, configuration_hash: configurationHash } }), 'execution');
const reference = (bytes: Uint8Array) => ({ key: `${workKey(message)}/objects/${contentHash(bytes).slice(7)}`,
  sha256: contentHash(bytes), bytes: bytes.length, versionId: 'local-v1' });
const objects = new Map([[reference(bundle).sha256, bundle]]);
let row: any, executions = 0, failCallback = true, acknowledgements = 0;
const workerDllSha256 = contentHash(await readFile(dll));
const handler = executionHandler({ dotnetPath: dotnet, workerDll: dll, workerDllSha256, codeRevision: revision,
  workspaceRoot: output, timeoutSeconds: 60 });
const ports: WorkerPorts = {
  leases: { async inspect() { return row; }, async claim(_w, owner, now) { row = { status: 'RUNNING', owner, fence: 1, lease_expires: now + 60 }; return { owner, fence: 1 }; },
    async heartbeat() {}, async complete(_w, _l, _n, result) { row = { status: 'COMPLETE', result }; } },
  artifacts: { async get(_w, ref) { const data = objects.get(ref.sha256); assert.ok(data); assert.deepEqual(reference(data), ref); return data; },
    async put(_w, data) { const bytes = Buffer.from(data); objects.set(contentHash(bytes), bytes); return reference(bytes); } },
  callbacks: { async heartbeat() {}, async complete() { if (failCallback) throw new Error('injected callback loss'); } },
  queue: { async heartbeat() {}, async acknowledge() { acknowledgements++; } },
  async resolveInput() { return reference(bundle); },
  handlers: { async execution(...args) { executions++; return handler(...args); } }
};
const delivery = { message, receiptHandle: 'local-test-receipt' };
const options = { owner: randomUUID(), maximumAttempts: 3, timeoutMilliseconds: 60000, heartbeatMilliseconds: 5000 };
await assert.rejects(processDelivery(delivery, ports, options), /callback/);
assert.equal(row.status, 'COMPLETE'); failCallback = false;
assert.equal(await processDelivery(delivery, ports, { ...options, owner: randomUUID() }), 'replayed');
assert.equal(executions, 1); assert.equal(acknowledgements, 1);
const resultBytes = objects.get(row.result.sha256)!;
const resultBundle = JSON.parse(resultBytes.toString());
const result = JSON.parse(Buffer.from(resultBundle.files['result.json'].base64, 'base64').toString());
assert.equal(result.discrete_log, '203'); assert.equal(result.verified, true);
await writeFile(join(output, 'input.json'), bundle, { flag: 'wx' });
await writeFile(join(output, 'result-bundle.json'), resultBytes, { flag: 'wx' });
await writeFile(join(output, 'evidence.json'), JSON.stringify({ schema_version: '14A.1', result: 'passed',
  execution: 'real-host-dotnet-through-worker-runner', transport: 'in-memory-fake-ports',
  input_sha256: contentHash(bundle), output_sha256: contentHash(resultBytes), worker_dll_sha256: workerDllSha256,
  code_revision: revision, discrete_log: result.discrete_log, verified: result.verified,
  actual_process_executions: executions, callback_loss_replayed: true, aws_calls: false }, null, 2), { flag: 'wx' });
console.log(`SCIENTIFIC_WORKER_VERIFIED ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
