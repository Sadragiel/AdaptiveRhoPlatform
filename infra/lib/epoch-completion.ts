import { DynamoDBDocumentClient, GetCommand, TransactGetCommand } from '@aws-sdk/lib-dynamodb';
import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { EpochResultPublisher } from './epoch-result-publisher.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';
import { contentHash } from './cloud-worker-contract.js';

/** Read-only result-set evidence. Not a workflow callback or capacity release.
 * Missing/corrupt evidence is an error, never a partial successful completion. */
export async function inspectEpochCompletion(doc: DynamoDBDocumentClient, table: string,
  store: EpochResultStore, inputs: EpochInputArtifacts, publisher: EpochResultPublisher,
  root: string, canonicalPlan: string, wire: string) {
  const plan = parseEpochWorkPlan(canonicalPlan, wire);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || !/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid completion scope');
  const tokens: string[] = [];
  const assignmentKey = (i: number) => ({ pk: 'EPOCH_CAMPAIGN#' + plan.campaign_id, sk: 'PARTITION#' + plan.epoch_id + '#' + i });
  for (let i = 0; i < plan.logical_partitions; i++) {
    const row = (await doc.send(new GetCommand({ TableName: table, Key: assignmentKey(i), ConsistentRead: true }))).Item;
    if (!row || typeof row.token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.token)
      || /[\r\n]/.test(row.token) || tokens.includes(row.token)) throw new Error('completion assignment absent or ambiguous');
    tokens.push(row.token);
  }
  const snapshot = async () => {
    const keys = [{ pk: 'ADMISSION#' + root, sk: 'STATE' },
      ...tokens.flatMap((token, i) => [assignmentKey(i), { pk: 'ADMISSION#' + root, sk: 'LAUNCH#' + token }]),
      { pk: 'EXPERIMENT#' + root, sk: 'METADATA' }];
    const response = await doc.send(new TransactGetCommand({ TransactItems: keys.map(Key => ({ Get: { TableName: table, Key } })) }));
    if (response.Responses?.length !== keys.length) throw new Error('incomplete completion snapshot');
    const state = response.Responses[0].Item;
    // Workflow identity belongs to the original admission, not the target epoch.
    // Allowlist the execution stage: absent/terminal/unknown states fail closed.
    const metadata = response.Responses.at(-1)?.Item;
    if (metadata?.status !== 'EXECUTION_QUEUED') throw new Error('completion workflow not active');
    if (!state || state.cancelled !== false || state.epoch_current?.campaign !== plan.campaign_id
      || state.epoch_current?.wire_hash !== wire || !Number.isSafeInteger(state.active) || state.active < 0)
      throw new Error('completion root no longer current');
    const slots = tokens.map((token, i) => {
      const assignment = response.Responses![1 + i * 2].Item, slot = response.Responses![2 + i * 2].Item;
      if (!assignment || assignment.version !== '14B.epoch-assignment.1' || assignment.token !== token
        || assignment.root_admission_id !== root || assignment.wire_plan_hash !== wire
        || !slot || slot.version !== '14B.epoch-slot.1' || slot.token !== token || slot.partition_index !== i
        || slot.wire_plan_hash !== wire || slot.experiment_id !== plan.experiment_id || slot.configuration_hash !== plan.configuration_hash
        || !['RESERVED', 'STOPPED'].includes(slot.status) || typeof slot.task_arn !== 'string'
        || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/.test(slot.task_arn) || /[\r\n]/.test(slot.task_arn))
        throw new Error('completion assignment or slot changed');
      return slot;
    });
    return { state, slots };
  };
  const initial = await snapshot(), partitions = [];
  let common: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], e = await store.inspectionExpectation(root, token);
    if (e.rootAdmissionId !== root || e.launchToken !== token || e.canonicalPlan !== canonicalPlan || e.wireHash !== wire || e.partitionIndex !== i)
      throw new Error('completion expected identity mismatch');
    const identity = JSON.stringify([e.codeRevision, e.workerDllSha256, e.imageDigest, e.inputSha256]);
    if (common !== undefined && common !== identity) throw new Error('mixed completion provenance');
    common = identity;
    const input = await inputs.load(root, token), result = await publisher.reconcile(root, token, input.bytes);
    partitions.push({ partition: i, token, artifact: result.artifact, verified: result.verified });
  }
  const final = await snapshot();
  if (final.slots.some((s, i) => s.task_arn !== initial.slots[i].task_arn)) throw new Error('task changed during completion inspection');
  const solutions = new Set(partitions.map(p => p.verified.discreteLog).filter(v => v !== null));
  if (solutions.size > 1) throw new Error('conflicting epoch solutions');
  const evidence = { schema_version: '14B.completion-evidence.1', root, wire, experiment: plan.experiment_id,
    outcome: partitions.some(p => p.verified.knownAnswerMatched === true) ? 'KNOWN_ANSWER_CONFIRMED'
      : solutions.size ? 'REPORTED_SOLUTION' : 'NO_SOLUTION',
    allReservationsStopped: final.state.active === 0 && final.slots.every(s => s.status === 'STOPPED'), partitions };
  const canonical = JSON.stringify(evidence);
  return { canonical, sha256: contentHash(Buffer.from(canonical)) };
}
