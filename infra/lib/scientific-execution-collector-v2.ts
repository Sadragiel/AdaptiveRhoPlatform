import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificBoundWorkV2 } from './scientific-work-contract-v2.js';
import { decodeExecutionEnvelopeV2 } from './scientific-execution-envelope-v2.js';
import { contentHash } from './cloud-worker-contract.js';

/** Read-only collector for the fixed two-partition smoke. Not acceptance and
 * not a general adaptive/replacement scheduler. Every reservation must count.
 * observe is a trusted ECS adapter, never worker-supplied completion metadata.
 * Caller must independently validate mathematics and full accepted ancestry. */
export async function collectScientificExecutionV2(store: Pick<ScientificCampaignStoreV2,
  'inspect' | 'inspectDispatch' | 'inspectExecutionReport'>, body: string,
  ports: { read(key: string, version: string, signal: AbortSignal): Promise<Uint8Array>;
    observe(taskArn: string, signal: AbortSignal): Promise<{ taskArn: string; lastStatus: string; exitCode: number }> },
  signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000)) {
  signal.throwIfAborted(); const work = parseScientificBoundWorkV2(body, 'execution');
  const before = await store.inspect(work.experiment_id);
  const active = (s: typeof before) => {
    const now = clock(); signal.throwIfAborted();
    if (!Number.isSafeInteger(now) || now < 0 || now >= s.state.deadline || s.state.cancelled
      || s.registration.campaignId !== work.experiment_id || s.registration.configurationHash !== work.configuration_hash)
      throw new Error('execution collection campaign inactive');
  };
  active(before);
  const owners = before.state.attempts.filter(x => x.stage === 'execution');
  if (owners.length !== 2 || owners.some(x => !x.stopped || !x.taskArn)
    || new Set(owners.map(x => x.id)).size !== 2 || new Set(owners.map(x => x.taskArn)).size !== 2)
    throw new Error('collector requires exactly two distinct attached STOPPED reservations');
  const members = [], partitions = new Set<number>(); let totalBytes = 0, common = '';
  for (const owner of owners) {
    signal.throwIfAborted();
    const observed = await ports.observe(owner.taskArn!, signal);
    if (observed.taskArn !== owner.taskArn || observed.lastStatus !== 'STOPPED' || observed.exitCode !== 0)
      throw new Error('execution task STOPPED/success not verified');
    const binding = await store.inspectDispatch(body, 'execution', owner.id);
    const settings = await ports.read(binding.dispatch.settings.key, binding.dispatch.settings.version_id, signal);
    if (settings.byteLength !== binding.dispatch.settings.bytes || settings.byteLength > 262144
      || contentHash(settings) !== binding.dispatch.settings.sha256) throw new Error('collector settings integrity mismatch');
    const config = JSON.parse(Buffer.from(settings).toString('utf8'));
    if (config.experiment_id !== work.experiment_id || config.configuration_hash !== work.configuration_hash
      || config.schema_version !== '2.0.0' || config.partition_count !== 2 || ![0, 1].includes(config.partition_index))
      throw new Error('collector settings partition mismatch');
    const handoff = await store.inspectExecutionReport(body, owner.id, owner.taskArn!);
    totalBytes += handoff.report.bytes;
    if (totalBytes > 100000000) throw new Error('execution collection byte budget exceeded');
    const bytes = await ports.read(handoff.report.key, handoff.report.version_id, signal);
    if (bytes.byteLength !== handoff.report.bytes || contentHash(bytes) !== handoff.report.sha256)
      throw new Error('execution collection report integrity mismatch');
    const output = decodeExecutionEnvelopeV2(bytes, { campaign: work.experiment_id,
      configurationHash: work.configuration_hash, attempt: owner.id, taskArn: owner.taskArn! });
    const l = output.lineage;
    if (l.settings_sha256 !== binding.dispatch.settings.sha256 || l.partition_index !== config.partition_index
      || partitions.has(l.partition_index)) throw new Error('execution report differs from assigned partition');
    partitions.add(l.partition_index);
    const signature = JSON.stringify([l.walk_configuration_hash, l.held_out_sha256, l.context_sha256, l.policy_sha256,
      binding.dispatch.image_digest, binding.dispatch.code_revision]);
    if (common && common !== signature) throw new Error('execution partitions use different scientific inputs/runtime');
    common = signature;
    members.push(Object.freeze({ attempt: owner.id, taskArn: owner.taskArn!, inputDigest: binding.inputDigest,
      claimDigest: handoff.claimDigest, reportDigest: handoff.digest, output }));
  }
  const after = await store.inspect(work.experiment_id); active(after);
  if (after.revision !== before.revision || after.digest !== before.digest || after.canonical !== before.canonical)
    throw new Error('execution collection snapshot changed');
  return Object.freeze({ members: Object.freeze(members), campaignRevision: before.revision, campaignDigest: before.digest });
}
