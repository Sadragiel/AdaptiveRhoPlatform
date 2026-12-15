import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ScientificStageV2, parseScientificBoundWorkV2 as parseScientificWorkV2 } from './scientific-work-contract-v2.js';
import { discoverEpochTask, MetadataReader, readTaskMetadata } from './epoch-worker-bootstrap.js';
import { materializeScientificInputsV2 } from './scientific-materializer-v2.js';
import { withScientificWorkerMonitorV2 } from './scientific-worker-monitor-v2.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentHash } from './cloud-worker-contract.js';
import { awaitScientificAttachmentV2 } from './scientific-await-attachment-v2.js';
import { scientificPilotWorkerTimeoutV2 } from './scientific-pilot-timing-v2.js';

export interface ScientificHostV2 {
  image_digest: string; code_revision: string;
  workspaceBase: string; metadataUri: string;
}
/** Internal composition, not a deployed entry point. Host expectations must come
 * from approved immutable dispatch/runtime configuration, never queue fields.
 * No task ARN input: discover it from ECS metadata and match the attached task.
 * No RunTask, output publication, callback or capacity release here.
 */
export async function bootstrapScientificWorkerV2<T>(store: ScientificCampaignStoreV2, body: string,
  stage: ScientificStageV2, attempt: string, host: ScientificHostV2,
  read: (key: string, version: string) => Promise<Uint8Array>, parent: AbortSignal,
  execute: (workspace: string, signal: AbortSignal, configurationPath: string) => Promise<T>,
  clock = () => Math.floor(Date.now() / 1000), metadata: MetadataReader = readTaskMetadata): Promise<T> {
  parent.throwIfAborted(); const runtime = { ...host }, work = parseScientificWorkV2(body, stage);
  const pinned = await store.inspectDispatch(body, stage, attempt);
  if (runtime.image_digest !== pinned.dispatch.image_digest || runtime.code_revision !== pinned.dispatch.code_revision)
    throw new Error('runtime differs from pinned dispatch');
  const h = { ...runtime, ...pinned.dispatch };
  const initial = await store.inspect(work.experiment_id), now = clock();
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(h.deadline) || h.deadline <= now
    || h.deadline > initial.state.deadline || h.deadline - now > initial.registration.envelope.stages[stage].taskDeadlineSeconds
    || h.deadline - now > scientificPilotWorkerTimeoutV2(initial.registration.envelope.pilotTiming,
      work.experiment_id, work.configuration_hash, stage) || initial.state.cancelled
    || initial.registration.configurationHash !== work.configuration_hash
    || initial.registration.envelope.stages[stage].imageDigest !== h.image_digest)
    throw new Error('host differs from active scientific campaign');
  const signal = AbortSignal.any([parent, AbortSignal.timeout((h.deadline - now) * 1000)]);
  const taskArn = await discoverEpochTask(h.metadataUri, h, signal, metadata);
  await awaitScientificAttachmentV2(store, work.experiment_id, stage, attempt, taskArn,
    work.configuration_hash, h.deadline, signal, clock);
  const settings = Buffer.from(await read(h.settings.key, h.settings.version_id));
  if (settings.length !== h.settings.bytes || contentHash(settings) !== h.settings.sha256) throw new Error('settings integrity mismatch');
  const prepared = await materializeScientificInputsV2(h.workspaceBase, body, stage,
    { campaign: store, completed: store.completed.bind(store), read }, signal, clock);
  signal.throwIfAborted();
  const configurationPath = join(prepared.workspace, 'stage-settings.json');
  await writeFile(configurationPath, settings, { flag: 'wx', mode: 0o400 });
  if ((await store.inspectDispatch(body, stage, attempt)).digest !== pinned.digest) throw new Error('dispatch changed during preparation');
  signal.throwIfAborted();
  // A lost committed claim reply throws: never inspect then execute on that path.
  await store.claimWorker(body, stage, attempt, taskArn);
  signal.throwIfAborted();
  return withScientificWorkerMonitorV2(store, body, stage, attempt, taskArn, h.deadline, signal,
    current => execute(prepared.workspace, current, configurationPath), clock);
}
