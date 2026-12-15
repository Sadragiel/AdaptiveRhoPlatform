import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { ArtifactTransport, CallbackTransport } from './cloud-worker-transports.js';
import { contentHash, parseWorkMessage } from './cloud-worker-contract.js';
import { inspectEpochCompletionCandidate } from './epoch-completion-candidate.js';
import { inspectEpochWorkflowBinding } from './epoch-workflow-binding.js';
import { advanceEpochCompletion } from './epoch-completion-coordinator.js';
import { parseEpochWorkPlan, serializeEpochWorkPlan, epochWorkPlanHash } from './epoch-work-plan.js';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { EpochTransition } from './epoch-transition.js';
import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { EpochResultPublisher } from './epoch-result-publisher.js';

export async function pollEpochCompletion(sfn: SFNClient, artifacts: Pick<ArtifactTransport, 'put' | 'get'>,
  ...args: Parameters<typeof inspectEpochCompletionCandidate>): Promise<'pending' | 'complete'> {
  const [doc, table, registry, transition, store, , , canonical, wire, clock] = args;
  const plan = parseEpochWorkPlan(canonical, wire), initial = await registry.inspect(plan.campaign_id), root = initial.rootAdmissionId;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)
    || !/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)) throw new Error('invalid epoch poll scope');
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  if (await get('ADMISSION#' + root, 'EPOCH_COMPLETION')) {
    await advanceEpochCompletion(sfn, artifacts, ...args); return 'complete';
  }
  const before = await inspectEpochWorkflowBinding(doc, table, registry, transition, canonical, wire, clock());
  let ready = true;
  for (let i = 0; i < plan.logical_partitions; i++) {
    const assignment = await get('EPOCH_CAMPAIGN#' + plan.campaign_id, 'PARTITION#' + plan.epoch_id + '#' + i);
    if (!assignment) { ready = false; continue; }
    if (assignment.version !== '14B.epoch-assignment.1' || assignment.root_admission_id !== root || assignment.wire_plan_hash !== wire
      || typeof assignment.token !== 'string' || /[\r\n]/.test(assignment.token)
      || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(assignment.token)) throw new Error('invalid pending epoch assignment');
    const slot = await get('ADMISSION#' + root, 'LAUNCH#' + assignment.token);
    if (!slot || slot.version !== '14B.epoch-slot.1' || slot.token !== assignment.token || slot.partition_index !== i
      || slot.wire_plan_hash !== wire || !['RESERVED', 'STOPPED'].includes(slot.status)) throw new Error('invalid pending epoch slot');
    if (slot.status !== 'STOPPED') ready = false;
    if (await get('ADMISSION#' + root, 'VERIFIED_RESULT#' + assignment.token)) await store.inspect(root, assignment.token);
    else ready = false;
  }
  const state = await get('ADMISSION#' + root, 'STATE');
  if (!Number.isSafeInteger(state?.active) || state!.active < 0) throw new Error('invalid pending epoch counters');
  if (state!.active !== 0) ready = false;
  if (ready) { await advanceEpochCompletion(sfn, artifacts, ...args); return 'complete'; }
  const row = await get('CALLBACK#' + root, 'EXECUTION');
  if (typeof row?.task_token !== 'string' || contentHash(Buffer.from(row.task_token)) !== before.callbackTokenHash)
    throw new Error('pending epoch callback changed');
  const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution', experiment_id: root,
    task_token: row.task_token, input: { experiment_id: root, configuration_hash: before.workflowConfigurationHash } }), 'execution');
  const after = await inspectEpochWorkflowBinding(doc, table, registry, transition, canonical, wire, clock());
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('pending epoch binding changed');
  const timestamp = clock();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp >= plan.deadline_unix_seconds) throw new Error('pending epoch expired');
  if (await sfn.config.maxAttempts() !== 1) throw new Error('pending heartbeat retries must be disabled');
  await new CallbackTransport(sfn).heartbeat(message);
  return 'pending';
}

/** Completion/readiness route only. Scheduling remains in dedicated epoch APIs. */
export class EpochCompletionRoute {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly table: string,
    private readonly artifacts: ArtifactTransport, private readonly sfn: SFNClient,
    private readonly clock = () => Math.floor(Date.now() / 1000)) {}
  async tick(root: string, _now: number): Promise<'pending' | 'complete'> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root) || /[\r\n]/.test(root)) throw new Error('invalid epoch route root');
    const state = (await this.doc.send(new GetCommand({ TableName: this.table,
      Key: { pk: 'ADMISSION#' + root, sk: 'STATE' }, ConsistentRead: true }))).Item;
    const campaign = state?.epoch_current?.campaign;
    if (typeof campaign !== 'string') throw new Error('epoch route missing campaign');
    const registry = new EpochPlanRegistry(this.doc, this.table), transition = new EpochTransition(this.doc, this.table);
    if ((await registry.inspect(campaign)).rootAdmissionId !== root) throw new Error('epoch route root mismatch');
    const { target } = await transition.inspect(campaign), store = new EpochResultStore(this.doc, this.table);
    return pollEpochCompletion(this.sfn, this.artifacts, this.doc, this.table, registry, transition, store,
      new EpochInputArtifacts(store, this.artifacts, this.clock), new EpochResultPublisher(store, this.artifacts, this.clock),
      serializeEpochWorkPlan(target), epochWorkPlanHash(target), this.clock);
  }
}
