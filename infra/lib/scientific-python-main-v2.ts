import { readFile, mkdir } from 'node:fs/promises';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { runScientificPythonHostV2, ScientificPythonAssignmentV2 } from './scientific-python-host-v2.js';

/** Dedicated image entry: no legacy/DP fallback, queue consumer or callback SDK. */
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--scientific-v2') throw new Error('explicit scientific mode required');
  const manifest = JSON.parse(await readFile('/app/runtime.json', 'utf8'));
  if (manifest.scientific_python_version !== '14B.scientific-python.2'
    || !/^[a-f0-9]{40}$/.test(manifest.code_revision) || !/^sha256:[a-f0-9]{64}$/.test(manifest.generator_dll_sha256))
    throw new Error('invalid immutable scientific runtime');
  const env = process.env;
  const text = (key: string, re: RegExp) => {
    const value = env[key]; if (!value || /[\r\n]/.test(value) || !re.test(value)) throw new Error('invalid scientific environment'); return value;
  };
  const a: ScientificPythonAssignmentV2 = {
    campaign: text('ADAPTIVE_RHO_SCIENTIFIC_CAMPAIGN', /^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/),
    attempt: text('ADAPTIVE_RHO_SCIENTIFIC_ATTEMPT', /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
    stage: text('ADAPTIVE_RHO_SCIENTIFIC_STAGE', /^(generation|evaluation|training|selection|reduction)$/) as ScientificPythonAssignmentV2['stage'],
    configurationHash: text('ADAPTIVE_RHO_CONFIGURATION_HASH', /^sha256:[a-f0-9]{64}$/),
    dispatchHash: text('ADAPTIVE_RHO_DISPATCH_HASH', /^sha256:[a-f0-9]{64}$/),
    launchToken: text('ADAPTIVE_RHO_LAUNCH_TOKEN', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
    deadline: Number(text('ADAPTIVE_RHO_DEADLINE', /^[1-9][0-9]{0,12}$/)),
    bucket: text('ARTIFACT_BUCKET', /^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/)
  };
  const metadataUri = text('ECS_CONTAINER_METADATA_URI_V4', /^http:\/\/169\.254\.170\.2\/v4\/[A-Za-z0-9-]{1,160}$/);
  const image = text('ADAPTIVE_RHO_IMAGE_DIGEST', /^sha256:[a-f0-9]{64}$/);
  const remaining = a.deadline * 1000 - Date.now();
  if (!Number.isSafeInteger(a.deadline) || remaining < 1 || remaining > 600000) throw new Error('expired scientific assignment');
  const abort = new AbortController();
  process.once('SIGTERM', () => abort.abort()); process.once('SIGINT', () => abort.abort());
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(remaining)]);
  const options = { region: 'us-east-1', maxAttempts: 1, requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const s3 = new S3Client(options), db = new DynamoDBClient(options);
  try {
    await mkdir('/tmp/scientific', { recursive: true, mode: 0o700 });
    const store = new ScientificCampaignStoreV2(DynamoDBDocumentClient.from(db), 'adaptive-rho-dev-control-metadata');
    await runScientificPythonHostV2(store, s3, a, { image_digest: image, code_revision: manifest.code_revision,
      workspaceBase: '/tmp/scientific', metadataUri }, { python: '/usr/local/bin/python', pythonSource: '/app/python',
      dotnet: '/usr/share/dotnet/dotnet', generatorDll: '/app/generator/AdaptiveRho.Cli.dll',
      generatorDllSha256: manifest.generator_dll_sha256, timeoutMilliseconds: Math.floor(remaining) }, signal);
    console.log('scientific_stage_published');
  } finally { s3.destroy(); db.destroy(); }
}
main().catch(() => { console.error('scientific_worker_failed'); process.exitCode = 1; });
