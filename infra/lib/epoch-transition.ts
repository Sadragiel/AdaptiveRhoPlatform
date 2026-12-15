import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { EpochDecisionStore } from './epoch-decision-store.js';
import { EpochDrain } from './epoch-drain.js';
import { appendEpochActivation, parseEpochJournal, replayEpochJournal } from './epoch-decision-journal.js';
import { epochWorkPlanHash } from './epoch-work-plan.js';

/** One initial-epoch transition, never a launch API. Old journal/drain are retained.
 * The caller explicitly chooses ABORTED_DRAIN, not scientific success. */
export class EpochTransition {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string) {}

  async activateAbortedInitial(campaign: string, revision: number, hash: string, now: number) {
    const source = await new EpochDecisionStore(this.doc, this.table).inspect(campaign);
    if (source.revision !== revision || source.journalHash !== hash || !source.replay.state.pending)
      throw new Error('transition requires current pending decision');
    const observed = await new EpochDrain(this.doc, this.table).inspect(campaign);
    if (observed.decisionRevision !== revision || observed.decisionHash !== hash)
      throw new Error('decision changed during closure inspection');
    const next = replayEpochJournal(appendEpochActivation(source.replay.journal, {
      sourceWireHash: observed.sourceWireHash, terminal: true, totalStarts: observed.totalStarts,
      activeReservations: 0, runningTasks: 0,
    }, now));
    const binding = source.binding, target = next.state.plan, rootPk = `ADMISSION#${binding.rootAdmissionId}`;
    const record = { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: 'INITIAL_TRANSITION', version: '14B.initial-transition.1',
      outcome: 'ABORTED_DRAIN', root_admission_id: binding.rootAdmissionId, source_revision: revision,
      source_journal_hash: hash, canonical: next.canonical, journal_hash: next.journalHash,
      target_wire_hash: epochWorkPlanHash(target), total_starts: observed.totalStarts };
    const items: NonNullable<TransactWriteCommandInput['TransactItems']> = [
      { ConditionCheck: { TableName: this.table, Key: { pk: record.pk, sk: 'DECISION_JOURNAL' },
        ConditionExpression: '#r = :r AND journal_hash = :h', ExpressionAttributeNames: { '#r': 'revision' },
        ExpressionAttributeValues: { ':r': revision, ':h': hash } } },
      { Update: { TableName: this.table, Key: { pk: rootPk, sk: 'STATE' },
        ConditionExpression: 'attribute_not_exists(epoch_current) AND cancelled = :false AND #active = :zero AND #starts = :starts AND envelope_hash = :envelope AND reserved_micro_usd = :reserved AND #a.#deadline = :deadline AND #drain.#campaign = :campaign AND #drain.#version = :version AND #drain.decision_hash = :hash AND #drain.decision_revision = :revision AND #drain.source_wire_hash = :source',
        UpdateExpression: 'SET epoch_current = :current',
        ExpressionAttributeNames: { '#active': 'active', '#starts': 'starts', '#a': 'admission', '#deadline': 'deadline',
          '#drain': 'epoch_drain', '#campaign': 'campaign', '#version': 'version' },
        ExpressionAttributeValues: { ':false': false, ':zero': 0, ':starts': observed.totalStarts,
          ':envelope': binding.prepared.envelope_hash, ':reserved': binding.prepared.reserved_micro_usd,
          ':deadline': target.deadline_unix_seconds, ':campaign': campaign, ':version': '14B.epoch-drain.1',
          ':hash': hash, ':revision': revision, ':source': observed.sourceWireHash,
          ':current': { campaign, epoch_id: target.epoch_id, experiment_id: target.experiment_id, wire_hash: record.target_wire_hash } } } },
      ...observed.stoppedSlots.map(slot => ({ ConditionCheck: { TableName: this.table, Key: { pk: rootPk, sk: `LAUNCH#${slot.token}` },
        ConditionExpression: '#status = :stopped AND task_arn = :arn AND envelope_hash = :envelope AND #token = :token',
        ExpressionAttributeNames: { '#status': 'status', '#token': 'token' },
        ExpressionAttributeValues: { ':stopped': 'STOPPED', ':arn': slot.taskArn, ':envelope': binding.prepared.envelope_hash, ':token': slot.token } } })),
      { Put: { TableName: this.table, Item: record, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: { pk: `EPOCH_EXPERIMENT#${target.experiment_id}`, sk: 'CAMPAIGN',
        version: '14B.transition-target.1', campaign_id: campaign, root_admission_id: binding.rootAdmissionId,
        wire_plan_hash: record.target_wire_hash }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ];
    await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
    return { target, journalHash: next.journalHash, outcome: 'ABORTED_DRAIN' as const };
  }

  /** Reconcile an uncertain commit. This does not re-run activation or launch. */
  async inspect(campaign: string) {
    const source = await new EpochDecisionStore(this.doc, this.table).inspect(campaign);
    const recordKey = { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: 'INITIAL_TRANSITION' };
    const get = async (Key: { pk: string; sk: string }) => (await this.doc.send(new GetCommand({ TableName: this.table, Key, ConsistentRead: true }))).Item;
    const row = await get(recordKey);
    if (!row || row.version !== '14B.initial-transition.1' || row.outcome !== 'ABORTED_DRAIN'
      || row.pk !== recordKey.pk || row.sk !== recordKey.sk || row.root_admission_id !== source.binding.rootAdmissionId
      || row.source_revision !== source.revision || row.source_journal_hash !== source.journalHash)
      throw new Error('transition absent or source mismatch');
    const restored = parseEpochJournal(row.canonical, row.journal_hash);
    const event = restored.journal.events.at(-1);
    if (event?.kind !== 'activation') throw new Error('transition activation missing');
    const expected = replayEpochJournal(appendEpochActivation(source.replay.journal, event.closure, event.now));
    if (expected.canonical !== restored.canonical || row.total_starts !== restored.totalStarts
      || row.target_wire_hash !== epochWorkPlanHash(restored.state.plan)) throw new Error('transition integrity mismatch');
    const target = restored.state.plan;
    const [root, mapping] = await Promise.all([
      get({ pk: `ADMISSION#${source.binding.rootAdmissionId}`, sk: 'STATE' }),
      get({ pk: `EPOCH_EXPERIMENT#${target.experiment_id}`, sk: 'CAMPAIGN' }),
    ]);
    if (root?.epoch_current?.campaign !== campaign || root.epoch_current.epoch_id !== target.epoch_id
      || root.epoch_current.experiment_id !== target.experiment_id || root.epoch_current.wire_hash !== row.target_wire_hash
      || !Number.isSafeInteger(root.starts) || root.starts < row.total_starts
      || mapping?.version !== '14B.transition-target.1' || mapping.campaign_id !== campaign
      || mapping.root_admission_id !== source.binding.rootAdmissionId || mapping.wire_plan_hash !== row.target_wire_hash)
      throw new Error('transition root or target mapping mismatch');
    return { target, journalHash: restored.journalHash, totalStartsAtClosure: restored.totalStarts, outcome: 'ABORTED_DRAIN' as const };
  }
}
