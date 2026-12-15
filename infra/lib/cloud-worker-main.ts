import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { executionHandler, ScientificRuntime } from './scientific-worker.js';
import { ArtifactTransport, QueueTransport, CallbackTransport } from './cloud-worker-transports.js';
import { LeaseTransport } from './cloud-worker-leases.js';
import { InputRegistry } from './cloud-worker-inputs.js';
import { processDelivery, workerFailureRecord } from './cloud-worker-runner.js';
import { contentHash, parseWorkMessage } from './cloud-worker-contract.js';
import { readyInterruptionHook, parseReadyTestSpec, readyTestSpecHash } from './ready-interruption-hook.js';
import { InterruptionReadiness } from './interruption-readiness.js';
import { runEpochWorkerMain } from './epoch-worker-main.js';
import { awaitMediumStopControl, mediumCalibrationWorker } from './medium-calibration-worker.js';
import { MEDIUM_CALIBRATION_STAGE_A } from './medium-calibration-admission.js';
import { mediumProfile } from './medium-calibration-route.js';
import { fixedStudyIdentity } from './chapter4-fixed-study.js';
import { fixedStudyWorker } from './chapter4-fixed-study-worker.js';
import { FixedStudyPhaseStore, fixedStudyTaskArn, runPhasedFixedStudyWorker } from './chapter4-phase-execution.js';

async function main() {
  const manifest = JSON.parse(await readFile('/app/runtime.json', 'utf8'));
  // Only a separately reviewed immutable runtime manifest can enable this.
  // Queue input and ambient environment cannot choose a fault-injection mode.
  const interruptionSpec = manifest.interruption_test === undefined ? undefined : parseReadyTestSpec(manifest.interruption_test);
  if (interruptionSpec && process.argv[2] !== '--partition') throw new Error('test image requires partition mode');
  const runtime: ScientificRuntime = { dotnetPath: '/usr/share/dotnet/dotnet', workerDll: '/app/worker/AdaptiveRho.Worker.dll',
    workerDllSha256: manifest.worker_dll_sha256, codeRevision: manifest.code_revision, workspaceRoot: '/tmp/jobs', timeoutSeconds: 60 };
  const abort = new AbortController();
  process.once('SIGTERM', () => {
    if (interruptionSpec) console.log(JSON.stringify({event:'interruption_sigterm_received',spec_sha256:readyTestSpecHash(interruptionSpec)}));
    abort.abort();
  });
  process.once('SIGINT', () => abort.abort());
  if (process.argv[2] === '--epoch-v1') {
    if (process.argv.length !== 3) throw new Error('unexpected epoch arguments');
    await runEpochWorkerMain(process.env, manifest, abort.signal);
    console.log('epoch_execution_complete'); return;
  }
  if (process.argv[2] === '--local-medium') {
    if (manifest.medium_calibration !== mediumProfile || process.argv.length !== 5 || interruptionSpec) throw Error('invalid local stage A mode');
    const input = await readFile('/input/bundle.json');
    const { experiment_id, image_digest } = JSON.parse(input.toString('utf8'));
    const configurationHash = contentHash(input);
    const localDeadline = Number(process.argv[4]);
    const handler = mediumCalibrationWorker(Number(process.argv[3]), image_digest, localDeadline);
    const result = await handler(input, { experimentId: experiment_id, configurationHash, taskClass: 'execution' }, abort.signal);
    process.stdout.write(Buffer.from(result)); process.stdout.write('\n');
    if (experiment_id.endsWith('-stop-control')) await awaitMediumStopControl(localDeadline, abort.signal, experiment_id);
    return;
  }
  if (process.argv[2] === '--local-fixed-study') {
    const experimentId = process.argv[3], partition = Number(process.argv[4]);
    if (manifest.fixed_study !== 'chapter4-cloud-fixed-work-shard.1' || process.argv.length !== 5 || interruptionSpec
      || !fixedStudyIdentity(experimentId) || (partition !== 0 && partition !== 1)) throw Error('invalid local fixed study mode');
    const input = await readFile('/input/bundle.json');
    const deadline = Math.floor(Date.now() / 1000) + 60;
    const result = await fixedStudyWorker(partition, deadline)(input,
      { experimentId, configurationHash: contentHash(input), taskClass: 'execution' }, abort.signal);
    process.stdout.write(Buffer.from(result));
    return;
  }
  if (['--local', '--local-shared'].includes(process.argv[2])) {
    if (process.argv[2] === '--local-shared') {
      const partition = Number(process.argv[3]);
      if (partition !== 0 && partition !== 1) throw new Error('invalid local partition');
      // Join only the local emulator network namespace; no configurable remote endpoint.
      runtime.shared = { endpoint: 'http://127.0.0.1:8000', partitionIndex: partition };
    }
    const input = await readFile('/input/bundle.json'); const b = JSON.parse(input.toString());
    const result = await executionHandler(runtime)(input, { experimentId: b.experiment_id, configurationHash: b.configuration_hash, taskClass: 'execution' }, abort.signal);
    await writeFile('/output/result-bundle.json', result, { flag: 'wx' }); console.log('local_execution_complete'); return;
  }
  if (!['--cloud', '--partition'].includes(process.argv[2])) throw new Error('explicit worker mode required');
  const id = process.env.ADAPTIVE_RHO_EXPERIMENT_ID, hash = process.env.ADAPTIVE_RHO_CONFIGURATION_HASH;
  const deadline = Number(process.env.ADAPTIVE_RHO_DEADLINE), remaining = deadline * 1000 - Date.now();
  const bucket = process.env.ARTIFACT_BUCKET, queueUrl = process.env.EXECUTION_QUEUE_URL;
  if (!id || !hash || !bucket || !/^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/.test(bucket)
    || !queueUrl || !Number.isSafeInteger(deadline) || remaining < 1000 || remaining > 600000) throw new Error('invalid cloud worker configuration');
  const fixed = fixedStudyIdentity(id);
  const medium = id.startsWith('v2-medium-a-');
  if (/^v2-medium-(?:b|s7q)-/.test(id) && (!fixed || manifest.fixed_study !== 'chapter4-cloud-fixed-work-shard.1'
    || process.argv[2] !== '--partition' || process.env.ADAPTIVE_RHO_MEDIUM_PROFILE !== MEDIUM_CALIBRATION_STAGE_A || interruptionSpec))
    throw Error('Fixed study worker profile not installed or assigned');
  if (fixed?.mode && manifest.fixed_study_phases !== 'chapter4-fixed-study-phases.1')
    throw Error('Phased fixed study image binding absent');
  const mediumControl = medium && id.endsWith('-stop-control');
  if (medium && (manifest.medium_calibration !== mediumProfile || process.argv[2] !== '--partition'
    || process.env.ADAPTIVE_RHO_MEDIUM_PROFILE !== MEDIUM_CALIBRATION_STAGE_A || interruptionSpec)) throw Error('stage A worker profile not installed or assigned');
  const timeout = mediumControl ? undefined : setTimeout(() => abort.abort(), remaining);
  // Explicit per-request limits and no automatic mutation retries.
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const sqs = new SQSClient(options), s3 = new S3Client(options), sfn = new SFNClient(options), dynamo = new DynamoDBClient(options);
  try {
    const doc = DynamoDBDocumentClient.from(dynamo), registry = new InputRegistry(doc, 'adaptive-rho-dev-control-metadata');
    const queue = new QueueTransport(sqs, queueUrl, 'execution');
    const partitionMode = process.argv[2] === '--partition';
    const partition = Number(process.env.ADAPTIVE_RHO_PARTITION_INDEX);
    if (partitionMode && partition !== 0 && partition !== 1) throw new Error('invalid assigned partition');
    const delivery = partitionMode ? { message: parseWorkMessage(JSON.stringify({ schema_version: '1.0.0',
      task_class: 'execution', task_token: 'partition-no-callback', experiment_id: id,
      input: { experiment_id: id, configuration_hash: hash } }), 'execution'), receiptHandle: 'partition-no-queue' } : await queue.receive();
    if (!delivery) throw new Error('assigned work not available');
    if (delivery.message.experimentId !== id || delivery.message.configurationHash !== hash) throw new Error('received other experiment; retained for redelivery');
    runtime.timeoutSeconds = Math.max(1, Math.min(60, Math.floor((deadline * 1000 - Date.now()) / 1000)));
    runtime.imageDigest = process.env.ADAPTIVE_RHO_IMAGE_DIGEST;
    if (!runtime.imageDigest) throw new Error('image provenance missing');
    if (fixed?.mode) {
      if (partition !== 0 && partition !== 1) throw Error('Invalid phased worker lane');
      const work = delivery.message, transport = new ArtifactTransport(s3, bucket, 131072);
      const input = await transport.get(work, await registry.resolve(work));
      await runPhasedFixedStudyWorker(work, input, deadline, partition, await fixedStudyTaskArn(process.env, abort.signal),
        new FixedStudyPhaseStore(doc, work), transport, abort.signal);
      console.log('phased_fixed_study_complete');
      return;
    }
    if (partitionMode) runtime.shared = { endpoint: 'aws', partitionIndex: partition as 0 | 1 };
    const noCallback = { async heartbeat() {}, async complete() {} };
    const noQueue = { async heartbeat() {}, async acknowledge() {} };
    await processDelivery(delivery, { queue: partitionMode ? noQueue : queue, artifacts: new ArtifactTransport(s3, bucket),
      callbacks: partitionMode ? noCallback : new CallbackTransport(sfn),
      leases: new LeaseTransport(doc, 'adaptive-rho-dev-control-metadata', partitionMode ? partition as 0 | 1 : undefined), resolveInput: work => registry.resolve(work),
      beforeExecute: interruptionSpec ? readyInterruptionHook(interruptionSpec, partition as 0 | 1,
        new InterruptionReadiness(doc), deadline) : undefined,
      handlers: { execution: fixed ? fixedStudyWorker(partition, deadline) : medium ? mediumCalibrationWorker(partition, runtime.imageDigest, deadline) : executionHandler(runtime) } },
    { owner: randomUUID(), maximumAttempts: medium || fixed ? 1 : 3,
      timeoutMilliseconds: Math.max(1, deadline * 1000 - Date.now()), heartbeatMilliseconds: 10000, signal: abort.signal });
    if (mediumControl) await awaitMediumStopControl(deadline, abort.signal, id);
    console.log('cloud_execution_complete');
  } finally { clearTimeout(timeout); sqs.destroy(); s3.destroy(); sfn.destroy(); dynamo.destroy(); }
}
main().catch(error => { console.error(JSON.stringify(workerFailureRecord(error))); process.exitCode = 1; });
