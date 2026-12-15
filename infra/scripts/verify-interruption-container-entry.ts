// Offline-only test composition. Never imported by the production entrypoint.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { processDelivery, workerFailureRecord, WorkerPorts } from '../lib/cloud-worker-runner.js';
import { createInterruptionWindow } from '../lib/interruption-window.js';
import { contentHash, parseWorkMessage, workKey } from '../lib/cloud-worker-contract.js';
import { executionHandler, parseScientificBundle } from '../lib/scientific-worker.js';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { InterruptionReadiness } from '../lib/interruption-readiness.js';
import { readyInterruptionHook } from '../lib/ready-interruption-hook.js';

async function main() {
  const mode = process.argv[2];
  assert.ok(process.argv.length === 3 && ['initial', 'replacement', 'timeout'].includes(mode));
  const specBytes = await readFile('/validation/spec.json');
  const spec = JSON.parse(specBytes.toString());
  assert.equal(spec.version, 'local-interruption-container-v1');
  assert.equal(spec.runtime_image, 'sha256:2621aacf8271500190ad427c0bf30f77f61a90226b6dc2f04cbc2fad5c8fc185');
  const input = await readFile('/validation/input.json');
  assert.equal(contentHash(input), spec.input_sha256);
  const bundle = JSON.parse(input.toString());
  assert.equal(bundle.experiment_id, 'step14b-interrupt-local-container');
  const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution',
    experiment_id: bundle.experiment_id, task_token: 'offline-only',
    input: { experiment_id: bundle.experiment_id, configuration_hash: bundle.configuration_hash } }), 'execution');
  const runtime = JSON.parse(await readFile('/app/runtime.json', 'utf8'));
  assert.equal(runtime.worker_dll_sha256, spec.worker_dll_sha256);
  assert.equal(runtime.code_revision, spec.code_revision);
  assert.equal(contentHash(await readFile('/app/worker/AdaptiveRho.Worker.dll')), spec.worker_dll_sha256);
  parseScientificBundle(input, message, runtime.code_revision);
  const abort = new AbortController();
  process.once('SIGTERM', () => abort.abort());
  process.once('SIGINT', () => abort.abort());
  const fence = mode === 'replacement' ? 2 : 1;
  const ref = (data: Uint8Array) => ({ key: `${workKey(message)}/objects/${contentHash(data).slice(7)}`,
    sha256: contentHash(data), bytes: data.length, versionId: 'local-only' });
  let executions = 0, heartbeats = 0, completed = false;
  assert.ok(spec.lease_transport === undefined || spec.lease_transport === 'dynamodb-local');
  const raw = spec.lease_transport === 'dynamodb-local' ? new DynamoDBClient({ endpoint: 'http://127.0.0.1:8000', region:'us-east-1',
    maxAttempts:1, requestHandler:{connectionTimeout:2000,requestTimeout:5000},credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'} }) : undefined;
  const doc = raw ? DynamoDBDocumentClient.from(raw) : undefined;
  const realLeases = doc ? new LeaseTransport(doc,'adaptive-rho-dev-control-metadata',0) : undefined;
  const realHook = doc ? readyInterruptionHook({version:'ready-interruption-v1',work:{experimentId:message.experimentId,
    taskClass:message.taskClass,configurationHash:message.configurationHash},inputSha256:spec.input_sha256,
    codeRevision:runtime.code_revision,holdSeconds:120},0,new InterruptionReadiness(doc),Math.floor(Date.now()/1000)+180,
    undefined,e=>console.log(JSON.stringify({...e,event:e.event==='interruption_window_ready'?'local_window_ready':e.event}))) : undefined;
  const window = createInterruptionWindow({ version: 'interruption-window-v1', work: message,
    partition: 0, holdMilliseconds: mode === 'timeout' ? 100 : 120000 });
  const handler = executionHandler({ dotnetPath: '/usr/share/dotnet/dotnet', workerDll: '/app/worker/AdaptiveRho.Worker.dll',
    workerDllSha256: runtime.worker_dll_sha256, codeRevision: runtime.code_revision,
    workspaceRoot: '/tmp/jobs', timeoutSeconds: 60 });
  const ports: WorkerPorts = {
    // These adapters deliberately model an already-authorized lease attempt.
    // This harness cannot establish distributed fencing/expiry/recovery proof.
    leases: realLeases ?? { async inspect() { return undefined; }, async claim(_w, owner) { return { owner, fence }; },
      async heartbeat() { heartbeats++; }, async complete() { completed = true; } },
    artifacts: { async get(_w, r) { assert.deepEqual(r, ref(input)); return input; },
      async put(_w, data) {
        const b = JSON.parse(Buffer.from(data).toString());
        assert.equal(b.input_sha256, spec.input_sha256);
        const bytes = Buffer.from(b.files['result.json'].base64, 'base64');
        assert.equal(contentHash(bytes), b.files['result.json'].sha256);
        const result = JSON.parse(bytes.toString());
        assert.equal(result.verified, true); assert.equal(result.discrete_log, '203');
        await writeFile('/output/result-bundle.json', data, { flag: 'wx' }); return ref(data);
      } },
    queue: { async heartbeat() {}, async acknowledge() {} },
    callbacks: { async heartbeat() {}, async complete() {} },
    async resolveInput() { return ref(input); },
    async beforeExecute(work, lease, signal) {
      if (realHook) {
        assert.equal(lease.fence,fence);
        return realHook(work,lease,signal,input);
      }
      console.log(JSON.stringify({ event: 'local_window_ready', mode, fence, spec_sha256: contentHash(specBytes) }));
      await window(work, lease, signal);
    },
    handlers: { async execution(...args) { executions++; return handler(...args); } }
  };
  try {
    await processDelivery({ message, receiptHandle: 'offline-only' }, ports,
      { owner: randomUUID(), maximumAttempts: 3, timeoutMilliseconds: realLeases?180000:150000, heartbeatMilliseconds: 1000, signal: abort.signal });
    if(realLeases) completed=(await realLeases.inspect(message))?.status==='COMPLETE';
    assert.equal(mode, 'replacement'); assert.equal(executions, 1); assert.equal(completed, true);
    await writeFile('/output/evidence.json', JSON.stringify({ mode, executions, heartbeats, completed,
      result: '203', verified: true, spec_sha256: contentHash(specBytes), transport: realLeases?'real-dynamodb-local-leases-other-ports-doubles':'in-memory-doubles',
      runtime_image: spec.runtime_image, worker_dll_sha256: spec.worker_dll_sha256 }), { flag: 'wx' });
  } catch (error) {
    console.log(JSON.stringify({ event: 'local_window_ended', mode, executions, heartbeats, completed,
      cancelled: abort.signal.aborted, failure: workerFailureRecord(error) }));
    throw error;
  } finally { raw?.destroy(); }
}
main().catch(error => { console.error(JSON.stringify(workerFailureRecord(error))); process.exitCode = 1; });
