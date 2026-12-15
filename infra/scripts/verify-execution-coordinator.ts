import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { Admission, DurableAdmission, BoundedLauncher } from '../lib/durable-execution.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { InputRegistry } from '../lib/cloud-worker-inputs.js';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { contentHash, parseWorkMessage, workKey } from '../lib/cloud-worker-contract.js';
import { executionHandler, runBoundedProcess } from '../lib/scientific-worker.js';
import { processDelivery } from '../lib/cloud-worker-runner.js';
import { ArtifactReference } from '../lib/cloud-worker-transports.js';

/** Real local DynamoDB, two real .NET processes; S3, ECS and SFN are explicit
 * test doubles. This is not live AWS or distributed-container acceptance. */
async function main() {
  const [endpoint, dotnet, dll, revision, mode = 'normal'] = process.argv.slice(2);
  if (!['normal', 'crash-retry'].includes(mode)) throw new Error('invalid verification mode');
  const injectCrash = mode === 'crash-retry';
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint ?? '') || !/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('local endpoint and revision required');
  const dynamo = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  const doc = DynamoDBDocumentClient.from(dynamo), ledger = new DurableAdmission(doc);
  const root = resolve('..'), output = await mkdtemp(join(root, 'artifacts/step14a/coordinator-'));
  const now = Math.floor(Date.now() / 1000), id = `coordinator-${randomUUID()}`;
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const configurationHash = JSON.parse(policy.toString()).configuration_hash;
  const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution', task_token: 'local-only-token',
    experiment_id: id, input: { experiment_id: id, configuration_hash: configurationHash } }), 'execution');
  const bundle = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: id, configuration_hash: configurationHash,
    code_revision: revision, context: { base64: context.toString('base64'), sha256: contentHash(context) },
    policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
    settings: { walk_count: 512, distinguished_bits: 3, max_segment_steps: 1024 } }));
  const reference = (data: Uint8Array): ArtifactReference => ({ key: `${workKey(message)}/objects/${contentHash(data).slice(7)}`,
    sha256: contentHash(data), bytes: data.length, versionId: 'local-v1' });
  const objects = new Map<string, Buffer>([[reference(bundle).sha256, bundle]]);
  const artifacts = { async get(_w: unknown, ref: ArtifactReference) {
    const data = objects.get(ref.sha256); assert.ok(data); assert.deepEqual(reference(data), ref); return data;
  }, async put(_w: unknown, data: Uint8Array) { const bytes = Buffer.from(data); objects.set(contentHash(bytes), bytes); return reference(bytes); } };
  const admission: Admission = { work: message, clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    month: new Date(now * 1000).toISOString().slice(0, 7), deadline: now + 1800,
    envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'c'.repeat(64)}`,
      maxTaskStarts: injectCrash ? 3 : 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60,
      vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000, maximumMicroUsd: 1000000 },
    rates: { id: 'synthetic-local-only', validUntilEpochSeconds: now + 3600, cpuMicroUsdPerSecond: 12,
      memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 } };
  const table = 'adaptive-rho-dev-control-metadata';
  const workflowArn = `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-smoke:${id}`;
  try {
    await ledger.register(admission, now, { artifact: reference(bundle),
      workflowArn: workflowArn.replace('adaptive-rho-dev-smoke:', 'adaptive-rho-dev-execution-smoke:') });
    await ledger.recordHeartbeat(now);
    const registry = new InputRegistry(doc, table);
    assert.deepEqual(await registry.resolve(message), reference(bundle));
    await assert.rejects(ledger.register(admission, now, { artifact: reference(bundle),
      workflowArn: workflowArn.replace('adaptive-rho-dev-smoke:', 'adaptive-rho-dev-execution-smoke:') }));
    let executions = 0, callbacks = 0, heartbeats = 0, injectedCrashes = 0;
    let accepted: ArtifactReference | undefined;
    const workerResults: Promise<PromiseSettledResult<unknown>>[] = [];
    const stopped: { token: string; task: string }[] = [];
    const launcher = { async launch(_id: string, token: string, launchTime: number) {
      const slot = await ledger.slot(id, token), partition = slot.partition_index as 0 | 1;
      const task = `${admission.clusterArn.replace(':cluster/', ':task/')}/${token.replaceAll('-', '')}`;
      await ledger.attach(id, token, task);
      const handler = executionHandler({ dotnetPath: dotnet, workerDll: dll, workerDllSha256: contentHash(await readFile(dll)),
        codeRevision: revision, workspaceRoot: output, timeoutSeconds: 60,
        shared: { endpoint, partitionIndex: partition }, imageDigest: admission.envelope.imageDigest });
      const run = processDelivery({ message, receiptHandle: 'local-partition' }, {
        leases: new LeaseTransport(doc, table, partition), artifacts,
        callbacks: { async heartbeat() {}, async complete() {} }, queue: { async heartbeat() {}, async acknowledge() {} },
        resolveInput: work => registry.resolve(work), handlers: { async execution(...args) {
          if (injectCrash && partition === 0 && injectedCrashes === 0) {
            injectedCrashes++;
            await runBoundedProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'],
              cwd: output, timeoutMilliseconds: 100, signal: args[2] });
            throw new Error('injected process unexpectedly survived');
          }
          executions++; return handler(...args);
        } }
      }, { owner: randomUUID(), maximumAttempts: 3, timeoutMilliseconds: 60000, heartbeatMilliseconds: 5000, now: () => launchTime });
      // Attach rejection handling immediately, even before the second launch.
      workerResults.push(run.then(value => ({ status: 'fulfilled', value }) as const,
        reason => ({ status: 'rejected', reason }) as const));
      stopped.push({ token, task });
      assert.ok(launchTime >= now); return task;
    } } as unknown as BoundedLauncher;
    const callbacksPort = { async fail() { throw new Error('unexpected failure callback'); },
      async heartbeat() { heartbeats++; }, async complete(_w: unknown, ref: ArtifactReference) {
      callbacks++;
      if (!accepted) { accepted = ref; throw new Error('injected lost success response'); }
      throw Object.assign(new Error('local expired token'), { name: 'TaskDoesNotExist' });
    } };
    let historyPages = 0;
    const sfn = { async send(command: any) {
      assert.equal(command.constructor.name, 'GetExecutionHistoryCommand');
      assert.equal(command.input.executionArn, workflowArn.replace('adaptive-rho-dev-smoke:', 'adaptive-rho-dev-execution-smoke:')); historyPages++;
      if (!command.input.nextToken) return { events: [], nextToken: 'local-page-2' };
      return { events: [{ taskSucceededEventDetails: { output: JSON.stringify({ experiment_id: id,
        configuration_hash: configurationHash, artifact: accepted }) } }] };
    } } as unknown as SFNClient;
    const create = () => new ExecutionCoordinator(doc, ledger, launcher, artifacts, callbacksPort, sfn);
    assert.equal(await create().capture(message, now), 'pending');
    assert.equal(workerResults.length, 2);
    const results = await Promise.all(workerResults);
    assert.equal(results.filter(r => r.status === 'rejected').length, injectCrash ? 1 : 0);
    // These are local mock task identities; real OS processes have exited above.
    for (const task of stopped) await ledger.releaseStopped(id, task.token, task.task);
    let recoveryTime = now + 1;
    if (injectCrash) {
      assert.equal(await create().tick(id, now + 30), 'pending');
      assert.equal(workerResults.length, 2, 'must wait for lease expiry before retry');
      assert.equal(await create().tick(id, now + 61), 'pending');
      assert.equal(workerResults.length, 3);
      const replacement = await workerResults[2]; if (replacement.status === 'rejected') throw replacement.reason;
      await ledger.releaseStopped(id, stopped[2].token, stopped[2].task);
      assert.equal((await new LeaseTransport(doc, table, 0).inspect(message))?.fence, 2);
      recoveryTime = now + 62;
    }
    await assert.rejects(create().tick(id, recoveryTime), /injected lost success response/);
    assert.equal((await new LeaseTransport(doc, table).inspect(message))?.status, 'COMPLETE');
    // New coordinator instance recovers only from durable state and workflow proof.
    assert.equal(await create().tick(id, recoveryTime + 1), 'complete');
    assert.equal(await create().capture(message, recoveryTime + 2), 'complete');
    assert.equal(executions, 2); assert.equal((await ledger.inspect(id)).starts, injectCrash ? 3 : 2);
    assert.ok(historyPages >= 4); assert.ok(heartbeats >= 2);
    const aggregate = JSON.parse((await artifacts.get(message, accepted!)).toString());
    assert.equal(aggregate.verified, true); assert.equal(aggregate.discrete_log, '203');
    assert.equal(aggregate.partitions.length, 2);
    const callbackRow = await doc.send(new GetCommand({ TableName: table, Key: { pk: `CALLBACK#${id}`, sk: 'EXECUTION' } }));
    assert.equal(callbackRow.Item?.delivered, true);
    const points = await doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points', ConsistentRead: true }));
    assert.ok(!points.LastEvaluatedKey, 'small fixture exceeds verifier page bound');
    const proof = points.Items?.find(p => p.point === 'CROSS_PARTITION_PROOF' && p.scope.includes(id));
    if (!injectCrash) assert.ok(proof, 'must prove a collision across this experiment partitions');
    await writeFile(join(output, 'aggregate.json'), JSON.stringify(aggregate, null, 2), { flag: 'wx' });
    if (proof) await writeFile(join(output, 'cross-partition-proof.json'), JSON.stringify(proof, null, 2), { flag: 'wx' });
    await writeFile(join(output, 'evidence.json'), JSON.stringify({ status: 'passed', real_backend: 'loopback-dynamodb',
      real_dotnet_processes: executions, mocked_services: ['S3', 'ECS', 'StepFunctions'], aws_calls: false,
      result: '203', cross_partition_collision: Boolean(proof), callback_response_loss: true, coordinator_restart: true,
      injected_process_crashes: injectedCrashes, bounded_retry_after_lease_expiry: injectCrash, mode,
      duplicate_delivery_without_recompute: true, history_pages: historyPages, callback_attempts: callbacks,
      global_slots_released_after_local_process_exit: true,
      input_sha256: contentHash(bundle), aggregate_sha256: accepted!.sha256, worker_dll_sha256: contentHash(await readFile(dll)),
      code_revision: revision, image_digest_is_synthetic: true }, null, 2), { flag: 'wx' });
    console.log(`COORDINATOR_VERIFIED ${output}`);
  } finally { dynamo.destroy(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
