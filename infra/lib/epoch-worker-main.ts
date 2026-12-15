import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ArtifactTransport } from './cloud-worker-transports.js';
import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { EpochResultPublisher } from './epoch-result-publisher.js';
import { bootstrapEpochWorker } from './epoch-worker-bootstrap.js';
import { EpochWorkerRuntime } from './epoch-worker.js';

export function epochWorkerConfiguration(env: NodeJS.ProcessEnv, manifest: any, now: number) {
  const root = env.ADAPTIVE_RHO_ROOT_ADMISSION_ID, token = env.ADAPTIVE_RHO_LAUNCH_TOKEN,
    hash = env.ADAPTIVE_RHO_DISPATCH_HASH, image = env.ADAPTIVE_RHO_IMAGE_DIGEST,
    bucket = env.ARTIFACT_BUCKET, metadata = env.ECS_CONTAINER_METADATA_URI_V4,
    deadline = Number(env.ADAPTIVE_RHO_DEADLINE);
  const digest = (v: unknown): v is string => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/.test(v) && !/[\r\n]/.test(v);
  if (manifest?.epoch_worker_version !== '14B.epoch-worker.1' || manifest.interruption_test !== undefined
    || typeof manifest.code_revision !== 'string' || !/^[a-f0-9]{40}$/.test(manifest.code_revision) || /[\r\n]/.test(manifest.code_revision)
    || !digest(manifest.worker_dll_sha256) || !digest(hash) || !digest(image)
    || !root || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || !token || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token) || /[\r\n]/.test(token)
    || !bucket || !/^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/.test(bucket) || /[\r\n]/.test(bucket)
    || !metadata || !/^http:\/\/169\.254\.170\.2\/v4\/[A-Za-z0-9-]{1,160}$/.test(metadata) || /[\r\n]/.test(metadata)
    || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(deadline) || deadline <= now || deadline - now > 600)
    throw new Error('invalid epoch worker configuration or manifest');
  return Object.freeze({ root, token, hash, image, bucket, metadata, deadline,
    revision: manifest.code_revision as string, dllHash: manifest.worker_dll_sha256 as string });
}
export type EpochWorkerConfiguration = ReturnType<typeof epochWorkerConfiguration>;

/** No queue acknowledgement, callback, retry or capacity release in this mode. */
export async function completeEpochWorker(config: EpochWorkerConfiguration, runtime: EpochWorkerRuntime,
  store: EpochResultStore, inputs: EpochInputArtifacts, publisher: EpochResultPublisher,
  signal: AbortSignal, now: () => number, bootstrap = bootstrapEpochWorker) {
  signal.throwIfAborted();
  const dispatch = await store.inspectDispatch(config.root, config.token), request = JSON.parse(dispatch.canonical);
  if (dispatch.sha256 !== config.hash || request.deadline !== config.deadline || request.image_digest !== config.image
    || typeof request.cluster !== 'string' || config.bucket !== 'adaptive-rho-dev-artifacts-' + request.cluster.split(':')[4] + '-us-east-1')
    throw new Error('epoch entry configuration differs from dispatch');
  const remaining = config.deadline - now();
  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 600) throw new Error('epoch entry deadline elapsed');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(remaining * 1000)]);
  const output = await bootstrap(store, inputs, config.root, config.token, runtime, config.metadata, bounded, now);
  bounded.throwIfAborted();
  const input = await inputs.load(config.root, config.token);
  bounded.throwIfAborted();
  await publisher.publish(config.root, config.token, input.bytes, output);
  bounded.throwIfAborted();
  const result = await publisher.reconcile(config.root, config.token, input.bytes);
  bounded.throwIfAborted();
  return result;
}

export async function runEpochWorkerMain(env: NodeJS.ProcessEnv, manifest: any, signal: AbortSignal) {
  const now = () => Math.floor(Date.now() / 1000);
  const config = epochWorkerConfiguration(env, manifest, now());
  signal.throwIfAborted();
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const s3 = new S3Client(options), dynamo = new DynamoDBClient(options);
  try {
    const store = new EpochResultStore(DynamoDBDocumentClient.from(dynamo), 'adaptive-rho-dev-control-metadata');
    const artifacts = new ArtifactTransport(s3, config.bucket);
    return await completeEpochWorker(config, { dotnetPath: '/usr/share/dotnet/dotnet',
      workerDll: '/app/worker/AdaptiveRho.Worker.dll', workerDllSha256: config.dllHash,
      codeRevision: config.revision, imageDigest: config.image, workspaceRoot: '/tmp/jobs',
      timeoutSeconds: Math.min(60, config.deadline - now()), endpoint: 'aws' },
    store, new EpochInputArtifacts(store, artifacts, now), new EpochResultPublisher(store, artifacts, now), signal, now);
  } finally { s3.destroy(); dynamo.destroy(); }
}
