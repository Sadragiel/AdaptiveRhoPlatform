import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { ControllerDecision, canonicalControllerDecision } from './epoch-decision-bridge.js';
import { appendEpochDecision, parseEpochJournal, replayEpochJournal } from './epoch-decision-journal.js';

const version = '14B.decision-store.1';
type Binding = Awaited<ReturnType<EpochPlanRegistry['inspect']>>;
const key = (campaign: string) => {
  if (typeof campaign !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(campaign) || /[\r\n]/.test(campaign))
    throw new Error('invalid campaign identifier');
  return { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: 'DECISION_JOURNAL' };
};

/** Append-only decision staging. No activation, task launch or budget mutation API.
 * Uncertain writes must be reconciled through inspect, not blindly retried. */
export class EpochDecisionStore {
  private readonly registry: EpochPlanRegistry;
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string) {
    this.registry = new EpochPlanRegistry(client, table);
  }

  private guards(binding: Binding, now: number): NonNullable<TransactWriteCommandInput['TransactItems']> {
    const p = binding.prepared;
    const deadline = JSON.parse(p.canonical_plan).deadline_unix_seconds;
    if (!Number.isSafeInteger(now) || now < 0 || now >= deadline) throw new Error('decision write deadline elapsed');
    return [
      { ConditionCheck: { TableName: this.table, Key: { pk: `EPOCH_CAMPAIGN#${p.campaign_id}`, sk: 'INITIAL_BINDING' },
        ConditionExpression: '#root = :root AND #p.#hash = :hash AND #p.#envelope = :envelope',
        ExpressionAttributeNames: { '#root': 'root_admission_id', '#p': 'prepared', '#hash': 'wire_plan_hash', '#envelope': 'envelope_hash' },
        ExpressionAttributeValues: { ':root': binding.rootAdmissionId, ':hash': p.wire_plan_hash, ':envelope': p.envelope_hash } } },
      { ConditionCheck: { TableName: this.table, Key: { pk: `ADMISSION#${binding.rootAdmissionId}`, sk: 'STATE' },
        ConditionExpression: '#kind = :kind AND #cancelled = :false AND #envelope = :envelope AND #admission.#deadline = :deadline AND #reserved = :reserved',
        ExpressionAttributeNames: { '#kind': 'kind', '#cancelled': 'cancelled', '#envelope': 'envelope_hash',
          '#admission': 'admission', '#deadline': 'deadline', '#reserved': 'reserved_micro_usd' },
        ExpressionAttributeValues: { ':kind': 'ADMISSION', ':false': false, ':envelope': p.envelope_hash,
          ':deadline': deadline, ':reserved': p.reserved_micro_usd } } },
    ];
  }

  async initialize(campaign: string, now: number): Promise<void> {
    const recordKey = key(campaign);
    const binding = await this.registry.inspect(campaign);
    const replay = replayEpochJournal({ version: '14B.decision-journal.1', initialPlan: binding.prepared.canonical_plan,
      initialWireHash: binding.prepared.wire_plan_hash, events: [] });
    await this.client.send(new TransactWriteCommand({ TransactItems: [...this.guards(binding, now),
      { Put: { TableName: this.table, Item: { ...recordKey, version, revision: 0, root_admission_id: binding.rootAdmissionId,
        canonical: replay.canonical, journal_hash: replay.journalHash }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }

  async inspect(campaign: string) {
    const recordKey = key(campaign);
    const binding = await this.registry.inspect(campaign);
    const { Item: row } = await this.client.send(new GetCommand({ TableName: this.table, Key: recordKey, ConsistentRead: true }));
    if (!row || row.version !== version || row.pk !== recordKey.pk || row.sk !== recordKey.sk
      || row.root_admission_id !== binding.rootAdmissionId || !Number.isSafeInteger(row.revision) || row.revision < 0
      || Object.keys(row).sort().join('|') !== ['pk', 'sk', 'version', 'revision', 'root_admission_id', 'canonical', 'journal_hash'].sort().join('|'))
      throw new Error('decision record absent or malformed');
    const replay = parseEpochJournal(row.canonical, row.journal_hash);
    if (replay.journal.initialPlan !== binding.prepared.canonical_plan || replay.journal.initialWireHash !== binding.prepared.wire_plan_hash
      || replay.journal.events.some(e => e.kind !== 'decision') || row.revision !== replay.journal.events.length)
      throw new Error('decision record binding or revision mismatch');
    return { revision: row.revision as number, journalHash: replay.journalHash, replay, binding };
  }

  async append(campaign: string, expectedRevision: number, expectedHash: string, decision: ControllerDecision, now: number) {
    // Snapshot caller input before any asynchronous operation.
    const snapshot = JSON.parse(canonicalControllerDecision(decision)) as ControllerDecision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof expectedHash !== 'string'
      || !/^sha256:[0-9a-f]{64}$/.test(expectedHash) || /[\r\n]/.test(expectedHash)) throw new Error('invalid decision CAS token');
    const current = await this.inspect(campaign);
    if (current.revision !== expectedRevision || current.journalHash !== expectedHash) throw new Error('stale decision CAS token; inspect to reconcile');
    const next = replayEpochJournal(appendEpochDecision(current.replay.journal, snapshot));
    if (next.journalHash === current.journalHash) return { revision: current.revision, journalHash: current.journalHash };
    await this.client.send(new TransactWriteCommand({ TransactItems: [...this.guards(current.binding, now),
      { Put: { TableName: this.table, Item: { ...key(campaign), version, revision: current.revision + 1,
        root_admission_id: current.binding.rootAdmissionId, canonical: next.canonical, journal_hash: next.journalHash },
        ConditionExpression: '#v = :v AND #r = :r AND #h = :h AND #root = :root',
        ExpressionAttributeNames: { '#v': 'version', '#r': 'revision', '#h': 'journal_hash', '#root': 'root_admission_id' },
        ExpressionAttributeValues: { ':v': version, ':r': expectedRevision, ':h': expectedHash, ':root': current.binding.rootAdmissionId } } },
    ] }));
    return { revision: current.revision + 1, journalHash: next.journalHash };
  }
}
