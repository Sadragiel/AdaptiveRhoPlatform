import type { S3Client } from '@aws-sdk/client-s3';
import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificBoundWorkV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';
import { ScientificInputS3V2 } from './scientific-input-s3-v2.js';
import { ScientificPublicationS3V2 } from './scientific-publication-s3-v2.js';
import { bootstrapScientificWorkerV2, ScientificHostV2 } from './scientific-worker-bootstrap-v2.js';
import { scientificCloudExecutionPartitionV2 } from './scientific-execution-partition-v2.js';
import { ScientificDpBoundaryV2, validateScientificDpBoundaryV2 } from './scientific-dp-scope-v2.js';
import type { ScientificRuntime } from './scientific-worker.js';
import { contentHash } from './cloud-worker-contract.js';
import { encodeExecutionEnvelopeV2 } from './scientific-execution-envelope-v2.js';

export interface ScientificExecutionAssignmentV2 {
  campaign: string; attempt: string; configurationHash: string;
  dispatchHash: string; launchToken: string; deadline: number; bucket: string;
}
/** No entrypoint/deployment authority: explicit cloud composition. Bootstrap
 * discovers ECS identity, claims once and monitors through S3 + durable handoff.
 * No queue token, manifest acceptance, callbacks, capacity release or RunTask. */
export async function runScientificExecutionHostV2(store: ScientificCampaignStoreV2, s3: S3Client,
  assignment: ScientificExecutionAssignmentV2, host: ScientificHostV2,
  runtime: Omit<ScientificRuntime, 'workspaceRoot' | 'shared' | 'epoch'>, boundary: ScientificDpBoundaryV2,
  parent: AbortSignal, clock = () => Math.floor(Date.now() / 1000),
  bootstrap = bootstrapScientificWorkerV2, partition = scientificCloudExecutionPartitionV2) {
  const a = { ...assignment }, h = { ...host }, r = { ...runtime }, b = { ...boundary };
  parent.throwIfAborted(); validateScientificDpBoundaryV2(b);
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(a.deadline) || a.deadline <= now || a.deadline - now > 600
    || b.campaign !== a.campaign || b.configurationHash !== a.configurationHash || b.codeRevision !== h.code_revision
    || r.codeRevision !== h.code_revision || r.imageDigest !== h.image_digest)
    throw new Error('execution host boundary/deadline mismatch');
  const signal = AbortSignal.any([parent, AbortSignal.timeout((a.deadline - now) * 1000)]);
  const body = await store.workerBody(a.campaign, a.attempt), work = parseScientificBoundWorkV2(body, 'execution');
  if (Object.hasOwn(JSON.parse(body), 'task_token')) throw new Error('execution worker cannot receive callback capability');
  const intent = await store.inspectLaunch(a.campaign, a.attempt);
  if (work.experiment_id !== a.campaign || work.configuration_hash !== a.configurationHash
    || intent.launchToken !== a.launchToken || intent.dispatchDigest !== a.dispatchHash
    || intent.dispatch.deadline !== a.deadline || intent.dispatch.image_digest !== h.image_digest
    || intent.dispatch.code_revision !== h.code_revision || intent.owner.stage !== 'execution')
    throw new Error('execution host assignment differs from launch binding');
  const input = new ScientificInputS3V2(s3, a.bucket, body, 'execution', intent.dispatch, signal);
  const output = new ScientificPublicationS3V2(s3, a.bucket, body, 'execution');
  const handler = partition(r, b);
  return bootstrap(store, body, 'execution', a.attempt, h, input.read.bind(input), signal,
    async (workspace, current, configuration) => {
      const result = await handler(workspace, current, configuration);
      current.throwIfAborted();
      // Bootstrap may have waited for controller attachment after the initial
      // launch read. Resolve the now attached identity, never accept one in input.
      const attached = (await store.inspect(a.campaign)).state.attempts.find(x => x.id === a.attempt);
      if (!attached?.taskArn || attached.stage !== 'execution' || attached.stopped) throw new Error('execution attachment absent');
      const bytes = encodeExecutionEnvelopeV2(result, { ...a, taskArn: attached.taskArn });
      const sha256 = contentHash(bytes), key = `${scientificWorkKeyV2(a.campaign, a.configurationHash, 'execution')}/objects/${sha256.slice(7)}`;
      const version_id = await output.putIfAbsent(key, bytes, current);
      const actual = await output.read(key, version_id, current);
      if (actual.length !== bytes.length || contentHash(actual) !== sha256) throw new Error('execution publication readback mismatch');
      current.throwIfAborted();
      const report = { key, version_id, sha256, bytes: bytes.length };
      await store.recordExecutionReport(body, a.attempt, attached.taskArn, report);
      current.throwIfAborted();
      return Object.freeze(report);
    }, clock);
}
