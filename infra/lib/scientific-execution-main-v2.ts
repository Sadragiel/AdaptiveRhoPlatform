import { readFile, mkdir } from 'node:fs/promises';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { runScientificExecutionHostV2, ScientificExecutionAssignmentV2 } from './scientific-execution-host-v2.js';
import { scientificAssemblyHashV2 } from './scientific-dp-scope-v2.js';
import { contentHash } from './cloud-worker-contract.js';

/** Dedicated DP image; no legacy fallback or controller capabilities. */
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--scientific-execution-v2') throw new Error('explicit execution mode required');
  const manifest = JSON.parse(await readFile('/app/runtime.json', 'utf8'));
  const workerDll = '/app/worker/AdaptiveRho.Worker.dll';
  if (manifest.scientific_execution_version !== '14B.scientific-execution.2'
    || !/^[a-f0-9]{40}$/.test(manifest.code_revision) || !/^sha256:[a-f0-9]{64}$/.test(manifest.worker_dll_sha256)
    || !/^[a-f0-9]{64}$/.test(manifest.assembly_hash)
    || contentHash(await readFile(workerDll)) !== manifest.worker_dll_sha256
    || await scientificAssemblyHashV2(workerDll) !== manifest.assembly_hash)
    throw new Error('invalid immutable execution runtime');
  const text = (key: string, re: RegExp) => {
    const v = process.env[key]; if (!v || /[\r\n]/.test(v) || !re.test(v)) throw new Error('invalid execution environment'); return v;
  };
  text('ADAPTIVE_RHO_SCIENTIFIC_STAGE', /^execution$/);
  const a: ScientificExecutionAssignmentV2 = {
    campaign: text('ADAPTIVE_RHO_SCIENTIFIC_CAMPAIGN', /^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/),
    attempt: text('ADAPTIVE_RHO_SCIENTIFIC_ATTEMPT', /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
    configurationHash: text('ADAPTIVE_RHO_CONFIGURATION_HASH', /^sha256:[a-f0-9]{64}$/),
    dispatchHash: text('ADAPTIVE_RHO_DISPATCH_HASH', /^sha256:[a-f0-9]{64}$/),
    launchToken: text('ADAPTIVE_RHO_LAUNCH_TOKEN', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
    deadline: Number(text('ADAPTIVE_RHO_DEADLINE', /^[1-9][0-9]{0,12}$/)),
    bucket: text('ARTIFACT_BUCKET', /^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/)
  };
  const metadataUri = text('ECS_CONTAINER_METADATA_URI_V4', /^http:\/\/169\.254\.170\.2\/v4\/[A-Za-z0-9-]{1,160}$/);
  const image = text('ADAPTIVE_RHO_IMAGE_DIGEST', /^sha256:[a-f0-9]{64}$/);
  const remaining = a.deadline * 1000 - Date.now();
  if (!Number.isSafeInteger(a.deadline) || remaining < 1 || remaining > 600000) throw new Error('expired assignment');
  const abort = new AbortController(); process.once('SIGTERM', () => abort.abort()); process.once('SIGINT', () => abort.abort());
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(remaining)]);
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const s3 = new S3Client(options), db = new DynamoDBClient(options);
  try {
    await mkdir('/tmp/scientific', { recursive: true, mode: 0o700 });
    const store = new ScientificCampaignStoreV2(DynamoDBDocumentClient.from(db), 'adaptive-rho-dev-control-metadata');
    await runScientificExecutionHostV2(store, s3, a, { image_digest: image, code_revision: manifest.code_revision,
      workspaceBase: '/tmp/scientific', metadataUri }, { dotnetPath: '/usr/share/dotnet/dotnet', workerDll,
      workerDllSha256: manifest.worker_dll_sha256, codeRevision: manifest.code_revision, imageDigest: image,
      timeoutSeconds: Math.max(1, Math.floor(remaining / 1000)) }, { campaign: a.campaign, configurationHash: a.configurationHash,
      codeRevision: manifest.code_revision, assemblyHash: manifest.assembly_hash }, signal);
    console.log('scientific_execution_report_published');
  } finally { s3.destroy(); db.destroy(); }
}
main().catch(() => { console.error('scientific_execution_worker_failed'); process.exitCode = 1; });
