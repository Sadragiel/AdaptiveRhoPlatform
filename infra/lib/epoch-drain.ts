import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { EpochDecisionStore } from './epoch-decision-store.js';

/** Initial-epoch drain only. Blocks new reservations; already reserved tasks may
 * finish through the existing bounded launcher. Never releases an uncertain slot. */
export class EpochDrain {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string) {}

  async begin(campaign: string, revision: number, hash: string, now: number) {
    const current = await new EpochDecisionStore(this.doc, this.table).inspect(campaign);
    const plan = current.replay.state.plan;
    if (!current.replay.state.pending || current.revision !== revision || current.journalHash !== hash
      || !Number.isSafeInteger(now) || now < 0 || now >= plan.deadline_unix_seconds)
      throw new Error('drain requires current pending decision before deadline');
    const drain = { version: '14B.epoch-drain.1', campaign, source_wire_hash: current.binding.prepared.wire_plan_hash,
      decision_hash: hash, decision_revision: revision };
    await this.doc.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: this.table, Key: { pk: `EPOCH_CAMPAIGN#${campaign}`, sk: 'DECISION_JOURNAL' },
        ConditionExpression: '#r = :r AND journal_hash = :h', ExpressionAttributeNames: { '#r': 'revision' },
        ExpressionAttributeValues: { ':r': revision, ':h': hash } } },
      { Update: { TableName: this.table, Key: { pk: `ADMISSION#${current.binding.rootAdmissionId}`, sk: 'STATE' },
        ConditionExpression: 'attribute_not_exists(epoch_drain) AND cancelled = :false AND envelope_hash = :h AND #a.#d = :d',
        UpdateExpression: 'SET epoch_drain = :drain', ExpressionAttributeNames: { '#a': 'admission', '#d': 'deadline' },
        ExpressionAttributeValues: { ':false': false, ':h': current.binding.prepared.envelope_hash,
          ':d': plan.deadline_unix_seconds, ':drain': drain } } },
    ] }));
    return drain;
  }

  /** Read-only assessment, not a closure certificate or activation authority.
   * STOPPED slots are written by the existing independent task reconciler.
   * Unattached reservations and incomplete/paginated inventory fail closed. */
  async inspect(campaign: string) {
    const current = await new EpochDecisionStore(this.doc, this.table).inspect(campaign);
    const pk = `ADMISSION#${current.binding.rootAdmissionId}`;
    const getRoot = async () => (await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk, sk: 'STATE' }, ConsistentRead: true }))).Item;
    const root = await getRoot();
    const drain = root?.epoch_drain;
    if (!root || drain?.version !== '14B.epoch-drain.1' || drain.campaign !== campaign
      || drain.source_wire_hash !== current.binding.prepared.wire_plan_hash || drain.decision_hash !== current.journalHash
      || drain.decision_revision !== current.revision || root.envelope_hash !== current.binding.prepared.envelope_hash
      || root.cancelled !== false || !Number.isSafeInteger(root.starts) || root.starts < 0
      || root.starts > current.replay.state.plan.maximum_total_starts || root.active !== 0)
      throw new Error('epoch is not drained or root identity changed');
    const slots = await this.doc.send(new QueryCommand({ TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': pk, ':prefix': 'LAUNCH#' }, Limit: 4 }));
    const rows = slots.Items ?? [];
    if (slots.LastEvaluatedKey || rows.length !== root.starts || rows.some(s => s.pk !== pk || s.status !== 'STOPPED'
      || typeof s.token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.token)
      || s.sk !== `LAUNCH#${s.token}` || s.envelope_hash !== root.envelope_hash
      || typeof s.task_arn !== 'string' || !s.task_arn.startsWith(root.admission.clusterArn.replace(':cluster/', ':task/') + '/')
      || !/^[a-f0-9]{32}$/.test(s.task_arn.split('/').at(-1) ?? '')))
      throw new Error('incomplete or unterminated launch inventory');
    const after = await getRoot();
    if (!after || after.starts !== root.starts || after.active !== 0 || after.cancelled !== false
      || JSON.stringify(after.epoch_drain) !== JSON.stringify(drain) || after.envelope_hash !== root.envelope_hash)
      throw new Error('root changed during drain inspection');
    return { version: '14B.drain-observation.1', campaign, sourceWireHash: drain.source_wire_hash as string,
      decisionRevision: current.revision, decisionHash: current.journalHash, totalStarts: root.starts as number,
      stoppedSlots: rows.map(s => ({ token: s.token as string, taskArn: s.task_arn as string })),
      // Never label an early drained epoch successful without verified result evidence.
      activationAuthorized: false as const };
  }
}
