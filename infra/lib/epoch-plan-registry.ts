import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { EpochEnvelopeInput, prepareEpochWork } from './epoch-work-binding.js';

const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function id(value: string) {
  if (typeof value !== 'string' || /[\r\n]/.test(value) || !identifier.test(value)) throw new Error('invalid epoch registry identifier');
  return value;
}
const campaignKey = (campaign: string) => ({ pk: `EPOCH_CAMPAIGN#${id(campaign)}`, sk: 'INITIAL_BINDING' });

/** Immutable initial binding to an ALREADY admitted root. Never registers/debits another admission.
 * Not yet called by deployed coordinator; later epochs need a separate fenced transition API. */
export class EpochPlanRegistry {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string) {
    if (!/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid registry table');
  }

  async bindInitial(canonicalPlan: string, wireHash: string, input: EpochEnvelopeInput, now: number): Promise<void> {
    const prepared = prepareEpochWork(canonicalPlan, wireHash, input, now);
    const e = input.envelope, r = input.rates;
    const boundedInput: EpochEnvelopeInput = {
      work: { experimentId: input.work.experimentId, configurationHash: input.work.configurationHash, taskClass: input.work.taskClass },
      deadline: input.deadline,
      envelope: { version: e.version, region: e.region, environment: e.environment, imageDigest: e.imageDigest,
        maxTaskStarts: e.maxTaskStarts, maxConcurrentTasks: e.maxConcurrentTasks, taskDeadlineSeconds: e.taskDeadlineSeconds,
        stopGraceSeconds: e.stopGraceSeconds, vcpu: e.vcpu, memoryGiB: e.memoryGiB,
        overheadMicroUsd: e.overheadMicroUsd, maximumMicroUsd: e.maximumMicroUsd },
      rates: { id: r.id, validUntilEpochSeconds: r.validUntilEpochSeconds, cpuMicroUsdPerSecond: r.cpuMicroUsdPerSecond,
        memoryMicroUsdPerGiBSecond: r.memoryMicroUsdPerGiBSecond, ipv4MicroUsdPerSecond: r.ipv4MicroUsdPerSecond },
    };
    // Freeze a value snapshot before awaiting any transport operation.
    const record = JSON.parse(JSON.stringify({ ...campaignKey(prepared.campaign_id),
      schema_version: '14B.initial-epoch-binding.1', prepared, input: boundedInput, bound_at: now,
      root_admission_id: prepared.experiment_id }));
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: this.table, Key: { pk: `ADMISSION#${prepared.experiment_id}`, sk: 'STATE' },
        ConditionExpression: '#kind = :kind AND envelope_hash = :envelope AND #starts = :zero AND #active = :zero AND cancelled = :false AND #admission.#deadline = :deadline AND #admission.#work.#experiment = :experiment AND #admission.#work.#config = :config AND #admission.#work.#class = :class',
        ExpressionAttributeNames: { '#kind': 'kind', '#starts': 'starts', '#active': 'active', '#admission': 'admission',
          '#deadline': 'deadline', '#work': 'work', '#experiment': 'experimentId', '#config': 'configurationHash', '#class': 'taskClass' },
        ExpressionAttributeValues: { ':kind': 'ADMISSION', ':envelope': prepared.envelope_hash, ':zero': 0, ':false': false,
          ':deadline': input.deadline, ':experiment': prepared.experiment_id, ':config': input.work.configurationHash, ':class': 'execution' } } },
      { Put: { TableName: this.table, Item: record, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: { pk: `EPOCH_EXPERIMENT#${prepared.experiment_id}`, sk: 'CAMPAIGN',
        schema_version: '14B.initial-epoch-binding.1', campaign_id: prepared.campaign_id, wire_plan_hash: wireHash },
        ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }

  async inspect(campaignId: string) {
    const key = campaignKey(campaignId);
    const { Item: row } = await this.client.send(new GetCommand({ TableName: this.table, Key: key, ConsistentRead: true }));
    if (!row || row.schema_version !== '14B.initial-epoch-binding.1' || row.pk !== key.pk || row.sk !== key.sk
      || !row.prepared || !row.input || !Number.isSafeInteger(row.bound_at) || row.bound_at < 0)
      throw new Error('initial epoch binding absent or malformed');
    const reconstructed = prepareEpochWork(row.prepared.canonical_plan, row.prepared.wire_plan_hash, row.input, row.bound_at);
    // DynamoDB maps do not preserve key order; compare every expected scalar and partitions separately.
    const { partitions, ...scalars } = reconstructed;
    if (Object.keys(row.prepared).length !== Object.keys(reconstructed).length
      || Object.entries(scalars).some(([key, value]) => row.prepared[key] !== value)
      || !Array.isArray(row.prepared.partitions) || JSON.stringify(row.prepared.partitions) !== JSON.stringify(partitions)
      || reconstructed.campaign_id !== campaignId || row.root_admission_id !== reconstructed.experiment_id)
      throw new Error('initial binding integrity mismatch');
    return Object.freeze({ prepared: reconstructed, rootAdmissionId: row.root_admission_id as string });
  }
}
