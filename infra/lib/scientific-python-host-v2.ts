import type { S3Client } from '@aws-sdk/client-s3';
import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificBoundWorkV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';
import { ScientificInputS3V2 } from './scientific-input-s3-v2.js';
import { ScientificPublicationS3V2 } from './scientific-publication-s3-v2.js';
import { runScientificPythonStageV2 } from './scientific-python-stage-v2.js';
import type { ScientificHostV2 } from './scientific-worker-bootstrap-v2.js';
import type { GenerationRuntimeV2 } from './scientific-training-handler-v2.js';

export interface ScientificPythonAssignmentV2 {
  campaign: string; attempt: string; stage: 'generation' | 'evaluation' | 'training' | 'selection' | 'reduction';
  configurationHash: string; dispatchHash: string; launchToken: string; deadline: number; bucket: string;
}
/** Concrete Python-stage composition. No queue token, launch, callback, acceptance
 * or accounting release. Execution/DP has a separate host, not a Python fallback.
 * Entry/image deployment is a separate gate; callers own bounded SDK clients. */
export async function runScientificPythonHostV2(store: ScientificCampaignStoreV2, s3: S3Client,
  assignment: ScientificPythonAssignmentV2, host: ScientificHostV2, runtime: GenerationRuntimeV2,
  parent: AbortSignal, clock = () => Math.floor(Date.now() / 1000),
  run = runScientificPythonStageV2) {
  const a = { ...assignment }, h = { ...host }, r = { ...runtime }; parent.throwIfAborted();
  if (!['generation', 'evaluation', 'training', 'selection', 'reduction'].includes(a.stage)) throw new Error('Python host cannot execute DP stage');
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(a.deadline) || a.deadline <= now || a.deadline - now > 600)
    throw new Error('invalid scientific host deadline');
  const signal = AbortSignal.any([parent, AbortSignal.timeout((a.deadline - now) * 1000)]);
  const body = await store.workerBody(a.campaign, a.attempt), work = parseScientificBoundWorkV2(body, a.stage);
  // Even a miswired store must not distribute controller capability to this host.
  const raw = JSON.parse(body);
  if (Object.hasOwn(raw, 'task_token') || !Object.hasOwn(raw, 'callback_token_hash')) throw new Error('worker body must not carry callback token');
  const intent = await store.inspectLaunch(a.campaign, a.attempt);
  if (work.experiment_id !== a.campaign || work.configuration_hash !== a.configurationHash
    || intent.launchToken !== a.launchToken || intent.dispatchDigest !== a.dispatchHash
    || intent.dispatch.deadline !== a.deadline || intent.dispatch.image_digest !== h.image_digest
    || intent.dispatch.code_revision !== h.code_revision || intent.owner.stage !== a.stage)
    throw new Error('scientific host assignment differs from launch binding');
  const input = new ScientificInputS3V2(s3, a.bucket, body, a.stage, intent.dispatch, signal);
  const output = new ScientificPublicationS3V2(s3, a.bucket, body, a.stage);
  const own = scientificWorkKeyV2(a.campaign, a.configurationHash, a.stage);
  const objects = {
    read: (key: string, version: string, requested?: AbortSignal) => {
      const current = requested ? AbortSignal.any([signal, requested]) : signal;
      return key === `${own}/manifest.json` || key.startsWith(`${own}/objects/`)
        ? output.read(key, version, current) : input.read(key, version, current);
    },
    putIfAbsent: (key: string, bytes: Uint8Array, current: AbortSignal) => output.putIfAbsent(key, bytes, AbortSignal.any([signal, current]))
  };
  signal.throwIfAborted();
  return run(store, body, a.stage, a.attempt, h, r, objects, signal, clock);
}
