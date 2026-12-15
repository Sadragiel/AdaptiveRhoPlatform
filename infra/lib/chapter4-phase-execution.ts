import { setTimeout as wait } from 'node:timers/promises';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { type WorkIdentity } from './cloud-worker-contract.js';
import { type ArtifactReference, type ArtifactTransport } from './cloud-worker-transports.js';
import { type BoundedLauncher, type DurableAdmission } from './durable-execution.js';
import { fixedStudyPhase, fixedStudyRowsHash, parseFixedStudyInput, readFixedStudyShard } from './chapter4-fixed-study.js';
import { fixedStudyWorker } from './chapter4-fixed-study-worker.js';

const table = 'adaptive-rho-dev-control-metadata';
type Lane = 0 | 1;
type PhaseArtifact = ArtifactReference & { task_arn: string };
type PhaseReceipt = { phase: number; started_at: string; accepted_at: string; shards: PhaseArtifact[] };
type PhaseState = {
  configuration_hash: string; phase: number; status: 'prepare' | 'run' | 'done';
  history: PhaseReceipt[]; started_at?: string; ready0?: string; ready1?: string;
  result0?: PhaseArtifact; result1?: PhaseArtifact;
};
type Artifacts = Pick<ArtifactTransport, 'get' | 'put'>;

export type PhaseStore = Pick<FixedStudyPhaseStore, 'read' | 'initialize' | 'ready' | 'publish' | 'open' | 'accept'>;

export class FixedStudyPhaseStore {
  constructor(private readonly doc: DynamoDBDocumentClient, private readonly work: WorkIdentity) {}
  private key() { return { pk: `EXPERIMENT#${this.work.experimentId}`, sk: 'FIXED_STUDY_PHASES' }; }
  async read(): Promise<PhaseState | undefined> {
    const value = (await this.doc.send(new GetCommand({ TableName: table, Key: this.key(), ConsistentRead: true }))).Item;
    if (!value) return;
    if (value.configuration_hash !== this.work.configurationHash || !['prepare', 'run', 'done'].includes(value.status)
      || !Number.isInteger(value.phase) || value.phase < 0 || value.phase > 2 || !Array.isArray(value.history)
      || value.history.length !== value.phase + (value.status === 'done' ? 1 : 0))
      throw Error('Fixed study phase state mismatch');
    return value as PhaseState;
  }
  async initialize() {
    await this.doc.send(new UpdateCommand({ TableName: table, Key: this.key(),
      ConditionExpression: 'attribute_not_exists(pk)',
      UpdateExpression: 'SET configuration_hash = :hash, #phase = :zero, #status = :prepare, history = :empty',
      ExpressionAttributeNames: { '#phase': 'phase', '#status': 'status' },
      ExpressionAttributeValues: { ':hash': this.work.configurationHash, ':zero': 0, ':prepare': 'prepare', ':empty': [] } }));
  }
  async ready(lane: Lane, taskArn: string) {
    await this.doc.send(new UpdateCommand({ TableName: table, Key: this.key(),
      ConditionExpression: 'configuration_hash = :hash AND #status = :prepare AND attribute_not_exists(#ready)',
      UpdateExpression: 'SET #ready = :arn',
      ExpressionAttributeNames: { '#status': 'status', '#ready': `ready${lane}` },
      ExpressionAttributeValues: { ':hash': this.work.configurationHash, ':prepare': 'prepare', ':arn': taskArn } }));
  }
  async publish(phase: number, lane: Lane, ref: PhaseArtifact) {
    await this.doc.send(new UpdateCommand({ TableName: table, Key: this.key(),
      ConditionExpression: 'configuration_hash = :hash AND #phase = :phase AND #status = :run AND #ready = :arn AND attribute_not_exists(#result)',
      UpdateExpression: 'SET #result = :result',
      ExpressionAttributeNames: { '#phase': 'phase', '#status': 'status', '#ready': `ready${lane}`, '#result': `result${lane}` },
      ExpressionAttributeValues: { ':hash': this.work.configurationHash, ':phase': phase, ':run': 'run', ':arn': ref.task_arn, ':result': ref } }));
  }
  async open(phase: number, startedAt: string) {
    await this.doc.send(new UpdateCommand({ TableName: table, Key: this.key(),
      ConditionExpression: 'configuration_hash = :hash AND #phase = :phase AND #status = :prepare',
      UpdateExpression: 'SET #status = :run, started_at = :started',
      ExpressionAttributeNames: { '#phase': 'phase', '#status': 'status' },
      ExpressionAttributeValues: { ':hash': this.work.configurationHash, ':phase': phase,
        ':prepare': 'prepare', ':run': 'run', ':started': startedAt } }));
  }
  async accept(receipt: PhaseReceipt) {
    const finished = receipt.phase === 2;
    await this.doc.send(new UpdateCommand({ TableName: table, Key: this.key(),
      ConditionExpression: 'configuration_hash = :hash AND #phase = :phase AND #status = :run AND started_at = :started',
      UpdateExpression: 'SET #status = :nextStatus, #phase = :next, history = list_append(history, :record) REMOVE started_at, result0, result1',
      ExpressionAttributeNames: { '#phase': 'phase', '#status': 'status' },
      ExpressionAttributeValues: { ':hash': this.work.configurationHash, ':phase': receipt.phase, ':run': 'run',
        ':started': receipt.started_at, ':nextStatus': finished ? 'done' : 'prepare',
        ':next': finished ? receipt.phase : receipt.phase + 1, ':record': [receipt] } }));
  }
}

function verifyTaskArn(arn: string) {
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/.test(arn))
    throw Error('Fixed study task ARN outside approved cluster');
  return arn;
}

export async function fixedStudyTaskArn(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const uri = new URL(env.ECS_CONTAINER_METADATA_URI_V4 ?? '');
  if (uri.origin !== 'http://169.254.170.2' || uri.username || uri.password || uri.search || uri.hash
    || !/^\/v4\/[a-zA-Z0-9_-]+$/.test(uri.pathname)) throw Error('Unapproved ECS metadata endpoint');
  const response = await fetch(`${uri.href}/task`, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]) });
  if (!response.ok) throw Error('ECS task metadata unavailable');
  return verifyTaskArn((await response.json()).TaskARN);
}

export async function runPhasedFixedStudyWorker(work: WorkIdentity, input: Uint8Array, deadline: number,
  lane: Lane, taskArn: string, store: PhaseStore, artifacts: Artifacts, signal: AbortSignal,
  compute = fixedStudyWorker, delay = () => wait(1000, undefined, { signal })) {
  const { mode } = parseFixedStudyInput(input, work);
  if (!mode || (lane !== 0 && lane !== 1)) throw Error('Invalid phased worker identity');
  verifyTaskArn(taskArn);
  let next = lane === 1 && mode === 'scheduled-1-2-1' ? 1 : 0;
  const last = next === 1 ? 1 : 2;
  await store.ready(lane, taskArn);
  while (Date.now() < deadline * 1000 - 3500) {
    signal.throwIfAborted();
    const state = await store.read();
    if (!state || state[`ready${lane}`] !== taskArn) throw Error('Phased worker lost ownership');
    if (next > last && state.history.length > last) return;
    if (state.phase > next || (state.phase === next && state.status === 'done')) throw Error('Phased worker missed assigned work');
    if (state.phase === next && state.status === 'run' && next <= last) {
      const raw = await compute(lane, deadline, next)(input, work, signal);
      const shard = JSON.parse(Buffer.from(raw).toString('utf8'));
      const ref = await artifacts.put(work, Buffer.from(JSON.stringify({ ...shard, task_arn: taskArn,
        experiment_id: work.experimentId, configuration_hash: work.configurationHash })));
      await store.publish(next, lane, { ...ref, task_arn: taskArn });
      next++;
    }
    await delay();
  }
  throw Error('Phased worker deadline elapsed');
}

async function loadSlot(ledger: Pick<DurableAdmission, 'slot'>, id: string, token: string) {
  try { return await ledger.slot(id, token); }
  catch (e) { if (!(e instanceof Error) || e.message !== 'launch reservation absent') throw e; }
}

export async function tickFixedStudyPhase(work: WorkIdentity, input: Uint8Array, store: PhaseStore,
  artifacts: Artifacts, ledger: Pick<DurableAdmission, 'slot' | 'reserve' | 'inspect'>,
  launcher: Pick<BoundedLauncher, 'launch' | 'confirmStopped'>, tokens: readonly [string, string], now: number) {
  const { mode } = parseFixedStudyInput(input, work);
  if (!mode) throw Error('Unrecognized phased fixed study');
  const id = work.experimentId;
  const state = await store.read();
  if (!state) { await store.initialize(); return; }
  const lanes = fixedStudyPhase(mode, state.phase).workers === 1 ? [0] as const : [0, 1] as const;
  async function stopped(lane: Lane) {
    const slot = await loadSlot(ledger, id, tokens[lane]);
    if (!slot?.task_arn) throw Error('Fixed study lane never started');
    if (slot.status === 'STOPPED') return verifyTaskArn(slot.task_arn);
    try { await launcher.confirmStopped(id, tokens[lane]); }
    catch (e) { if (!(e instanceof Error) || e.message !== 'task is not confirmed stopped') throw e; return; }
    return verifyTaskArn(slot.task_arn);
  }
  function receiptRows(records: PhaseReceipt[]) {
    return Promise.all(records.flatMap(record => record.shards.map(async (ref, lane) => {
      const { task_arn, experiment_id, configuration_hash, ...shard } = JSON.parse(
        Buffer.from(await artifacts.get(work, ref)).toString('utf8'));
      if (task_arn !== ref.task_arn || experiment_id !== id || configuration_hash !== work.configurationHash)
        throw Error('Fixed study phase artifact binding mismatch');
      return readFixedStudyShard(Buffer.from(JSON.stringify(shard)), work, input, lane, record.phase).rows;
    })));
  }
  if (state.status === 'done') {
    const primary = await stopped(0), secondary = await stopped(1);
    if (!primary || !secondary) return;
    const admission = await ledger.inspect(id);
    if (primary === secondary || admission.active !== 0 || admission.starts !== 2 || admission.cancelled)
      throw Error('Invalid phased fixed study closure');
    const rows = (await receiptRows(state.history)).flat().sort((a, b) => a[0] - b[0]);
    if (rows.length !== 64 || rows.some((segment, i) => segment[0] !== i)) throw Error('Invalid phased work inventory');
    return { phases: state.history, task_arns: [primary, secondary], total_transitions: 12_288,
      merged_work_sha256: fixedStudyRowsHash(rows) };
  }
  if (state.status === 'prepare') {
    if (mode === 'scheduled-1-2-1' && state.phase === 2 && !await stopped(1)) return;
    let ready = true;
    for (const lane of lanes) {
      const slot = await loadSlot(ledger, id, tokens[lane]);
      if (!slot) {
        await ledger.reserve(id, tokens[lane], now, lane);
        await launcher.launch(id, tokens[lane], now);
        ready = false;
      } else if (slot.status === 'STOPPED') {
        throw Error('Required fixed study lane already stopped');
      } else {
        if (!slot.task_arn || state[`ready${lane}`] === undefined) ready = false;
        else if (state[`ready${lane}`] !== verifyTaskArn(slot.task_arn)) throw Error('Worker readiness task mismatch');
      }
    }
    if (ready) await store.open(state.phase, new Date().toISOString());
    return;
  }
  const shards = [];
  for (const lane of lanes) {
    const shard = state[`result${lane}`];
    if (!shard) return;
    if (shard.task_arn !== state[`ready${lane}`]) throw Error('Fixed study result did not come from the active lane');
    shards.push(shard);
  }
  if (!state.started_at) throw Error('Fixed study phase has no start receipt');
  const receipt = { phase: state.phase, started_at: state.started_at, accepted_at: '', shards };
  await receiptRows([receipt]);
  await store.accept({ ...receipt, accepted_at: new Date().toISOString() });
}
