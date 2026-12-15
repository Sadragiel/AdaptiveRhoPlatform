import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { EpochTransition } from './epoch-transition.js';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { estimateEnvelope } from './execution-envelope.js';
import { epochWorkPlanHash } from './epoch-work-plan.js';

/** Initial assignment of target logical partitions only. No ECS, retries or release.
 * Reservations remain charged on uncertain responses; reconcile using inspect. */
export class EpochReservation {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string) {}
  async reserve(campaign: string, partition: number, token: string, now: number) {
    if (typeof token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token) || /[\r\n]/.test(token)
      || !Number.isSafeInteger(partition) || partition < 0 || partition > 1) throw new Error('invalid epoch assignment');
    const { target, journalHash } = await new EpochTransition(this.doc, this.table).inspect(campaign);
    const binding = await new EpochPlanRegistry(this.doc, this.table).inspect(campaign);
    const rootPk = `ADMISSION#${binding.rootAdmissionId}`;
    const root = (await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk: rootPk, sk: 'STATE' }, ConsistentRead: true }))).Item;
    if (!root?.admission) throw new Error('root admission missing');
    const a = root.admission, estimate = estimateEnvelope(a.envelope, a.rates, now);
    if (partition >= target.logical_partitions || now + estimate.billableSecondsPerStart > target.deadline_unix_seconds
      || a.deadline !== target.deadline_unix_seconds || a.month !== new Date(now * 1000).toISOString().slice(0, 7)
      || a.work.experimentId !== binding.rootAdmissionId || root.cancelled !== false || root.epoch_completion !== undefined
      || !Number.isSafeInteger(root.starts) || root.starts < 0 || root.starts > target.maximum_total_starts
      || !Number.isSafeInteger(root.active) || root.active < 0 || root.active > root.starts
      || estimate.envelopeHash !== binding.prepared.envelope_hash || root.envelope_hash !== estimate.envelopeHash
      || root.reserved_micro_usd !== estimate.reservedMicroUsd || target.maximum_total_starts > a.envelope.maxTaskStarts
      || target.maximum_concurrent_workers > a.envelope.maxConcurrentTasks) throw new Error('target reservation outside root envelope');
    const wire = epochWorkPlanHash(target);
    const slot = { pk: rootPk, sk: `LAUNCH#${token}`, version: '14B.epoch-slot.1', status: 'RESERVED', token,
      reserved_at: now, partition_index: partition, envelope_hash: estimate.envelopeHash, campaign_id: campaign,
      epoch_id: target.epoch_id, experiment_id: target.experiment_id, configuration_hash: target.configuration_hash, wire_plan_hash: wire };
    await this.doc.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: this.table, Key: { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: 'INITIAL_TRANSITION' },
        ConditionExpression: 'journal_hash = :j AND target_wire_hash = :w', ExpressionAttributeValues: { ':j': journalHash, ':w': wire } } },
      { ConditionCheck: { TableName: this.table, Key: { pk: 'WATCHDOG', sk: 'HEALTH' },
        ConditionExpression: 'last_success BETWEEN :oldest AND :now', ExpressionAttributeValues: { ':oldest': Math.max(0, now - 90), ':now': now } } },
      { Update: { TableName: this.table, Key: { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' },
        ConditionExpression: 'attribute_not_exists(active) OR active < :max', UpdateExpression: 'ADD active :one',
        ExpressionAttributeValues: { ':max': 2, ':one': 1 } } },
      { Update: { TableName: this.table, Key: { pk: rootPk, sk: 'STATE' },
        ConditionExpression: 'attribute_not_exists(epoch_completion) AND cancelled = :false AND epoch_current.wire_hash = :wire AND epoch_current.campaign = :campaign AND envelope_hash = :envelope AND reserved_micro_usd = :reserved AND #a.#d = :deadline AND #starts < :maxStarts AND #active < :maxActive',
        UpdateExpression: 'ADD #starts :one, #active :one',
        ExpressionAttributeNames: { '#a': 'admission', '#d': 'deadline', '#starts': 'starts', '#active': 'active' },
        ExpressionAttributeValues: { ':false': false, ':wire': wire, ':campaign': campaign, ':envelope': estimate.envelopeHash,
          ':reserved': estimate.reservedMicroUsd, ':deadline': target.deadline_unix_seconds, ':maxStarts': target.maximum_total_starts,
          ':maxActive': target.desired_workers, ':one': 1 } } },
      { Put: { TableName: this.table, Item: slot, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: `PARTITION#${target.epoch_id}#${partition}`,
        version: '14B.epoch-assignment.1', token, root_admission_id: binding.rootAdmissionId, wire_plan_hash: wire },
        ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
    return slot;
  }

  async inspect(campaign: string, partition: number) {
    if (!Number.isSafeInteger(partition) || partition < 0 || partition > 1) throw new Error('invalid partition');
    const { target } = await new EpochTransition(this.doc, this.table).inspect(campaign);
    const binding = await new EpochPlanRegistry(this.doc, this.table).inspect(campaign);
    const get = async (pk: string, sk: string) => (await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk, sk }, ConsistentRead: true }))).Item;
    if (partition >= target.logical_partitions) throw new Error('partition outside target');
    const assignment = await get(`EPOCH_CAMPAIGN#${campaign}`, `PARTITION#${target.epoch_id}#${partition}`);
    if (!assignment || assignment.version !== '14B.epoch-assignment.1' || assignment.root_admission_id !== binding.rootAdmissionId
      || assignment.wire_plan_hash !== epochWorkPlanHash(target) || typeof assignment.token !== 'string'
      || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(assignment.token)) throw new Error('assignment absent or invalid');
    const slot = await get(`ADMISSION#${binding.rootAdmissionId}`, `LAUNCH#${assignment.token}`);
    if (!slot || slot.version !== '14B.epoch-slot.1' || slot.token !== assignment.token || slot.partition_index !== partition
      || slot.campaign_id !== campaign || slot.epoch_id !== target.epoch_id || slot.experiment_id !== target.experiment_id
      || slot.configuration_hash !== target.configuration_hash || slot.wire_plan_hash !== assignment.wire_plan_hash
      || slot.envelope_hash !== binding.prepared.envelope_hash || !['RESERVED', 'STOPPED'].includes(slot.status))
      throw new Error('epoch slot identity mismatch');
    return slot;
  }
}
