import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ECSClient, RunTaskCommand, DescribeTasksCommand, DescribeTaskDefinitionCommand, ListTasksCommand, StopTaskCommand, type Task } from '@aws-sdk/client-ecs';
import { ExecutionEnvelope, RateSnapshot, estimateEnvelope } from './execution-envelope.js';
import { WorkIdentity, validateIdentity, workKey } from './cloud-worker-contract.js';
import { ArtifactReference } from './cloud-worker-transports.js';
import { MEDIUM_CALIBRATION_STAGE_A, usesRunningStopControl, MEDIUM_STOP_CONTROL_RUNNING_SECONDS,
  MEDIUM_STOP_CONTROL_STARTUP_SECONDS, mediumCalibrationBinding, mediumCalibrationLedgerCondition } from './medium-calibration-admission.js';

export interface Admission { work: WorkIdentity; envelope: ExecutionEnvelope; rates: RateSnapshot;
  deadline: number; month: string; clusterArn: string }
export interface LaunchConfig { taskDefinitionArn: string; subnetIds: string[]; securityGroupId: string }
const tableName = 'adaptive-rho-dev-control-metadata';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function clock(now: number) { if (!Number.isSafeInteger(now) || now < 0) throw new Error('invalid execution clock'); }
function stateKey(id: string) { return { pk: `ADMISSION#${id}`, sk: 'STATE' }; }
function slotKey(id: string, token: string) { if (!uuid.test(token)) throw new Error('invalid launch token'); return { pk: `ADMISSION#${id}`, sk: `LAUNCH#${token}` }; }
function validate(admission: Admission, now: number) {
  validateIdentity(admission.work); clock(now);
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(admission.clusterArn)
    || !Number.isSafeInteger(admission.deadline) || admission.deadline <= now || admission.deadline > now + 86400
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(admission.month)
    || admission.month !== new Date(now * 1000).toISOString().slice(0, 7)
    || admission.month !== new Date(admission.deadline * 1000).toISOString().slice(0, 7)) throw new Error('invalid admission');
  return estimateEnvelope(admission.envelope, admission.rates, now);
}
export class DurableAdmission {
  constructor(private readonly client: DynamoDBDocumentClient) {}
  async register(admission: Admission, now: number, prepared?: { artifact: ArtifactReference; workflowArn: string }): Promise<void> {
    if (/^v2-medium-(?:[ab]|s7q)-/.test(admission.work.experimentId)) throw new Error('stage A requires explicit admission');
    await this.registerPrepared(admission, now, prepared);
  }
  async registerMediumCalibration(admission: Admission, now: number,
    prepared: { artifact: ArtifactReference; workflowArn: string; taskDefinitionArn: string }): Promise<void> {
    if (!prepared?.taskDefinitionArn) throw new Error('stage A requires a qualified task definition');
    await this.registerPrepared(admission, now, prepared, prepared.taskDefinitionArn);
  }
  private async registerPrepared(admission: Admission, now: number,
    prepared?: { artifact: ArtifactReference; workflowArn: string }, mediumTaskDefinitionArn?: string): Promise<void> {
    const estimate = validate(admission, now);
    const medium = mediumTaskDefinitionArn === undefined ? undefined
      : mediumCalibrationBinding(admission, mediumTaskDefinitionArn, estimate.billableSecondsPerStart);
    const initial: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [];
    if (prepared) {
      const a = prepared.artifact, work = admission.work;
      if (work.taskClass !== 'execution' || !/^sha256:[a-f0-9]{64}$/.test(a.sha256)
        || a.key !== `${workKey(work)}/objects/${a.sha256.slice(7)}` || !a.versionId || a.versionId === 'null'
        || !Number.isSafeInteger(a.bytes) || a.bytes < 1 || a.bytes > 12 * 1024 * 1024
        || prepared.workflowArn !== `arn:aws:states:us-east-1:${admission.clusterArn.split(':')[4]}:execution:adaptive-rho-dev-execution-smoke:${work.experimentId}`)
        throw new Error('invalid prepared execution input');
      initial.push({ Put: { TableName: tableName, Item: { pk: `EXPERIMENT#${work.experimentId}`, sk: 'METADATA',
        status: 'EXECUTION_QUEUED', configuration_hash: work.configurationHash, execution_arn: prepared.workflowArn },
        ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: tableName, Item: { pk: `EXPERIMENT#${work.experimentId}`, sk: `INPUT#${workKey(work)}`,
        schema_version: '1.0.0', experiment_id: work.experimentId, task_class: work.taskClass,
        configuration_hash: work.configurationHash, artifact: a }, ConditionExpression: 'attribute_not_exists(pk)' } });
    }
    const monthKey = { pk: `MONTH#${admission.month}`, sk: 'EXECUTION_RESERVATIONS' };
    const budget = medium ? mediumCalibrationLedgerCondition((await this.client.send(new GetCommand({
      TableName: tableName, Key: monthKey, ConsistentRead: true,
    }))).Item, estimate.reservedMicroUsd) : {
      ConditionExpression: 'attribute_not_exists(reserved_micro_usd) OR reserved_micro_usd <= :remaining',
      ExpressionAttributeValues: { ':amount': estimate.reservedMicroUsd, ':remaining': 4000000 - estimate.reservedMicroUsd },
    };
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: tableName, Key: monthKey, UpdateExpression: 'ADD reserved_micro_usd :amount', ...budget } },
      { Put: { TableName: tableName, Item: { ...stateKey(admission.work.experimentId), kind: 'ADMISSION', admission,
        envelope_hash: estimate.envelopeHash, reserved_micro_usd: estimate.reservedMicroUsd, starts: 0, active: 0, cancelled: false,
        ...(medium ? { medium_calibration: medium } : {}) },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    , ...initial] }));
  }
  async inspect(id: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error('invalid admission identity');
    const r = await this.client.send(new GetCommand({ TableName: tableName, Key: stateKey(id), ConsistentRead: true }));
    if (!r.Item || r.Item.kind !== 'ADMISSION' || r.Item.admission?.work?.experimentId !== id) throw new Error('admission absent');
    return r.Item;
  }
  async reserve(id: string, token: string, now: number, partitionIndex: 0 | 1 = 0) {
    if (partitionIndex !== 0 && partitionIndex !== 1) throw new Error('invalid partition reservation');
    clock(now); const key = slotKey(id, token), state = await this.inspect(id);
    await this.requireHealthyWatchdog(now);
    const a = state.admission as Admission, estimate = validate(a, now);
    if (state.envelope_hash !== estimate.envelopeHash || state.cancelled || state.epoch_drain !== undefined
      || now + a.envelope.taskDeadlineSeconds + 60 + a.envelope.stopGraceSeconds > a.deadline) throw new Error('launch refused');
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: tableName, Key: { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' },
        ConditionExpression: 'attribute_not_exists(active) OR active < :max', UpdateExpression: 'ADD active :one',
        ExpressionAttributeValues: { ':max': 2, ':one': 1 } } },
      { Update: { TableName: tableName, Key: stateKey(id),
        ConditionExpression: 'attribute_not_exists(epoch_drain) AND cancelled = :false AND envelope_hash = :hash AND starts < :starts AND active < :active',
        UpdateExpression: 'ADD starts :one, active :one', ExpressionAttributeValues: { ':false': false, ':hash': estimate.envelopeHash,
          ':starts': a.envelope.maxTaskStarts, ':active': a.envelope.maxConcurrentTasks, ':one': 1 } } },
      { Put: { TableName: tableName, Item: { ...key, token, status: 'RESERVED', reserved_at: now, partition_index: partitionIndex,
        envelope_hash: estimate.envelopeHash }, ConditionExpression: 'attribute_not_exists(pk)' } }
    ] }));
    return a;
  }
  async slot(id: string, token: string) {
    const response = await this.client.send(new GetCommand({ TableName: tableName, Key: slotKey(id, token), ConsistentRead: true }));
    if (!response.Item) throw new Error('launch reservation absent'); return response.Item;
  }
  async attach(id: string, token: string, taskArn: string) {
    await this.client.send(new UpdateCommand({ TableName: tableName, Key: slotKey(id, token),
      ConditionExpression: '#s = :reserved AND (attribute_not_exists(task_arn) OR task_arn = :arn)',
      UpdateExpression: 'SET task_arn = :arn', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':reserved': 'RESERVED', ':arn': taskArn } }));
  }
  async releaseStopped(id: string, token: string, taskArn: string, mediumStopCode?: string) {
    // Caller MUST independently DescribeTasks -> STOPPED before this transaction.
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: tableName, Key: { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' },
        ConditionExpression: 'active > :zero', UpdateExpression: 'ADD active :minus',
        ExpressionAttributeValues: { ':zero': 0, ':minus': -1 } } },
      { Update: { TableName: tableName, Key: slotKey(id, token), ConditionExpression: '#s = :reserved AND task_arn = :arn',
        UpdateExpression: mediumStopCode === undefined ? 'SET #s = :stopped' : 'SET #s = :stopped, ecs_stop_code = :code',
        ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':reserved': 'RESERVED', ':stopped': 'STOPPED', ':arn': taskArn,
          ...(mediumStopCode === undefined ? {} : { ':code': mediumStopCode }) } } },
      { Update: { TableName: tableName, Key: stateKey(id), ConditionExpression: 'active > :zero',
        UpdateExpression: 'ADD active :minus', ExpressionAttributeValues: { ':zero': 0, ':minus': -1 } } }
    ] }));
  }
  async latch(id: string) {
    await this.client.send(new UpdateCommand({ TableName: tableName, Key: stateKey(id),
      ConditionExpression: 'attribute_exists(pk)', UpdateExpression: 'SET cancelled = :true', ExpressionAttributeValues: { ':true': true } }));
  }
  async activeAdmissions(reconcilableOnly = false) {
    const items: Record<string, any>[] = []; let cursor: Record<string, any> | undefined;
    do {
      const result = await this.client.send(new ScanCommand({ TableName: tableName, ConsistentRead: true,
        FilterExpression: reconcilableOnly
          ? '#kind = :kind AND attribute_not_exists(reconciliation_settled)' : '#kind = :kind',
        ExpressionAttributeNames: { '#kind': 'kind' },
        ExpressionAttributeValues: { ':kind': 'ADMISSION' }, ExclusiveStartKey: cursor }));
      items.push(...(result.Items ?? [])); cursor = result.LastEvaluatedKey;
    } while (cursor);
    return items;
  }
  async stopIntent(id: string, arn: string, now: number) {
    clock(now);
    const result = await this.client.send(new UpdateCommand({ TableName: tableName,
      Key: { pk: `ADMISSION#${id}`, sk: `STOP#${arn}` },
      UpdateExpression: 'SET requested_at = if_not_exists(requested_at, :now)',
      ExpressionAttributeValues: { ':now': now }, ReturnValues: 'ALL_NEW' }));
    if (!Number.isSafeInteger(result.Attributes?.requested_at)) throw new Error('invalid stop intent');
    return result.Attributes!.requested_at as number;
  }
  async claimMediumCalibrationLaunch(id: string, token: string, envelopeHash: string, now: number) {
    clock(now);
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: tableName, Key: stateKey(id),
        ConditionExpression: 'cancelled = :false AND envelope_hash = :hash AND medium_calibration.schemaVersion = :medium AND #admission.#deadline > :now',
        ExpressionAttributeNames: { '#admission': 'admission', '#deadline': 'deadline' },
        ExpressionAttributeValues: { ':false': false, ':hash': envelopeHash, ':medium': MEDIUM_CALIBRATION_STAGE_A, ':now': now } } },
      { Update: { TableName: tableName, Key: slotKey(id, token),
        ConditionExpression: '#status = :reserved AND envelope_hash = :hash AND attribute_not_exists(task_arn) AND attribute_not_exists(launch_requested_at)',
        UpdateExpression: 'SET launch_requested_at = :now', ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':reserved': 'RESERVED', ':hash': envelopeHash, ':now': now } } },
    ] }));
  }
  async claimMediumCalibrationStop(id: string, arn: string, now: number, runningControl = false) {
    clock(now);
    const key = { pk: `ADMISSION#${id}`, sk: `STOP#${arn}` };
    const readIntent = async () => {
      const item = (await this.client.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }))).Item;
      if (!item) return undefined;
      const requestedAt = item.requested_at;
      if (!Number.isSafeInteger(requestedAt) || requestedAt < 0 || requestedAt > now) throw new Error('invalid stage A stop intent');
      return { first: false, requestedAt: requestedAt as number };
    };
    const prior = await readIntent();
    if (prior) return prior;
    try {
      await this.client.send(new UpdateCommand({ TableName: tableName, Key: key,
        ConditionExpression: 'attribute_not_exists(requested_at)',
        UpdateExpression: runningControl ? 'SET requested_at = :now, running_control = :true' : 'SET requested_at = :now',
        ExpressionAttributeValues: runningControl ? { ':now': now, ':true': true } : { ':now': now } }));
      return { first: true, requestedAt: now };
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error;
      const observed = await readIntent();
      if (!observed) throw new Error('stage A stop intent could not be reconciled');
      return observed;
    }
  }
  async mediumStopRequested(id: string, arn: string, requireRunningControl = false) {
    const result = await this.client.send(new GetCommand({ TableName: tableName,
      Key: { pk: `ADMISSION#${id}`, sk: `STOP#${arn}` }, ConsistentRead: true }));
    return Number.isSafeInteger(result.Item?.requested_at) && (!requireRunningControl || result.Item?.running_control === true);
  }
  async externallyCancelled(id: string) {
    const result = await this.client.send(new GetCommand({ TableName: tableName,
      Key: { pk: `EXPERIMENT#${id}`, sk: 'METADATA' }, ConsistentRead: true }));
    return !result.Item || ['CANCELLED', 'FAILED', 'COMPLETED', 'SUCCEEDED'].includes(result.Item.status);
  }
  async recordHeartbeat(now: number) {
    clock(now);
    await this.client.send(new UpdateCommand({ TableName: tableName, Key: { pk: 'WATCHDOG', sk: 'HEALTH' },
      UpdateExpression: 'SET last_success = :now', ExpressionAttributeValues: { ':now': now } }));
  }
  async requireHealthyWatchdog(now: number) {
    clock(now);
    const health = await this.client.send(new GetCommand({ TableName: tableName, Key: { pk: 'WATCHDOG', sk: 'HEALTH' }, ConsistentRead: true }));
    if (!Number.isSafeInteger(health.Item?.last_success) || health.Item!.last_success > now || now - health.Item!.last_success > 90)
      throw new Error('independent watchdog is not healthy');
  }
}

export class BoundedLauncher {
  constructor(private readonly ecs: ECSClient, private readonly admission: DurableAdmission, private readonly config: LaunchConfig) {
    if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:task-definition\/adaptive-rho-dev-[a-z-]+:[0-9]+$/.test(config.taskDefinitionArn)
      || config.subnetIds.length < 1 || config.subnetIds.length > 2 || config.subnetIds.some(s => !/^subnet-[a-f0-9]+$/.test(s))
      || !/^sg-[a-f0-9]+$/.test(config.securityGroupId)) throw new Error('unapproved launch configuration');
  }
  async launch(id: string, token: string, now: number) {
    const state = await this.admission.inspect(id), a = state.admission as Admission;
    validate(a, now);
    if (state.cancelled || a.clusterArn.split(':')[4] !== this.config.taskDefinitionArn.split(':')[4]) throw new Error('launch refused');
    const medium = state.medium_calibration;
    if (medium && (medium.schemaVersion !== MEDIUM_CALIBRATION_STAGE_A || medium.taskDefinitionArn !== this.config.taskDefinitionArn))
      throw new Error('stage A task definition mismatch');
    const slot = await this.admission.slot(id, token);
    if (slot.version !== undefined || slot.epoch_id !== undefined) throw new Error('epoch slot requires versioned launcher');
    if (slot.status !== 'RESERVED' || slot.envelope_hash !== state.envelope_hash || !Number.isSafeInteger(slot.reserved_at)
      || now < slot.reserved_at || now - slot.reserved_at > 60) throw new Error('launch reservation expired');
    if (medium && (slot.launch_requested_at !== undefined || slot.task_arn !== undefined))
      throw new Error('stage A launch already has durable intent');
    const definition = (await this.ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: this.config.taskDefinitionArn }))).taskDefinition;
    const container = definition?.containerDefinitions?.[0];
    if (!definition || definition.taskDefinitionArn !== this.config.taskDefinitionArn || definition.cpu !== '1024'
      || definition.memory !== '2048' || definition.networkMode !== 'awsvpc' || definition.containerDefinitions?.length !== 1
      || definition.runtimePlatform?.cpuArchitecture !== 'X86_64' || definition.runtimePlatform?.operatingSystemFamily !== 'LINUX'
      || container?.name !== 'worker' || !container.image?.endsWith(`@${a.envelope.imageDigest}`)) throw new Error('unreviewed task definition');
    if (medium && container.stopTimeout !== a.envelope.stopGraceSeconds) throw new Error('stage A ECS stop timeout mismatch');
    if (await this.admission.externallyCancelled(id)) throw new Error('experiment cancelled or absent');
    // Reconciliation of an existing reservation must obey the same health gate.
    await this.admission.requireHealthyWatchdog(now);
    if (medium) await this.admission.claimMediumCalibrationLaunch(id, token, state.envelope_hash, now);
    // Stable clientToken and request body across retries. Never free an uncertain slot.
    const result = await this.ecs.send(new RunTaskCommand({ cluster: a.clusterArn, taskDefinition: this.config.taskDefinitionArn,
      clientToken: token, count: 1, launchType: 'FARGATE', startedBy: token,
      networkConfiguration: { awsvpcConfiguration: { subnets: this.config.subnetIds,
        securityGroups: [this.config.securityGroupId], assignPublicIp: 'ENABLED' } },
      tags: [{ key: 'ExperimentId', value: id }, { key: 'ConfigurationHash', value: a.work.configurationHash },
        { key: 'LaunchToken', value: token }, { key: 'EnvelopeHash', value: state.envelope_hash }],
      overrides: { containerOverrides: [{ name: 'worker', environment: [
        { name: 'ADAPTIVE_RHO_EXPERIMENT_ID', value: id }, { name: 'ADAPTIVE_RHO_CONFIGURATION_HASH', value: a.work.configurationHash },
        { name: 'ADAPTIVE_RHO_PARTITION_INDEX', value: String(slot.partition_index ?? 0) },
        { name: 'ADAPTIVE_RHO_IMAGE_DIGEST', value: a.envelope.imageDigest },
        { name: 'ADAPTIVE_RHO_DEADLINE', value: String(Math.min(a.deadline, slot.reserved_at + a.envelope.taskDeadlineSeconds)) },
        ...(medium ? [{ name: 'ADAPTIVE_RHO_MEDIUM_PROFILE', value: MEDIUM_CALIBRATION_STAGE_A }] : [])
      ] }] } }));
    if (result.failures?.length || result.tasks?.length !== 1 || !result.tasks[0].taskArn) throw new Error('task launch uncertain or failed');
    const arn = result.tasks[0].taskArn;
    if (!arn.startsWith(a.clusterArn.replace(':cluster/', ':task/') + '/')) throw new Error('unexpected task scope');
    await this.admission.attach(id, token, arn); return arn;
  }
  async confirmStopped(id: string, token: string) {
    const state = await this.admission.inspect(id), slot = await this.admission.slot(id, token);
    if (slot.status === 'STOPPED') return;
    if (!slot.task_arn) throw new Error('uncertain task must be reconciled before release');
    const r = await this.ecs.send(new DescribeTasksCommand({ cluster: state.admission.clusterArn, tasks: [slot.task_arn] }));
    if (r.failures?.length || r.tasks?.length !== 1 || r.tasks[0].taskArn !== slot.task_arn || r.tasks[0].lastStatus !== 'STOPPED')
      throw new Error('task is not confirmed stopped');
    const observed = r.tasks[0];
    if (state.medium_calibration && (observed.clusterArn !== state.admission.clusterArn
      || observed.taskDefinitionArn !== state.medium_calibration.taskDefinitionArn || observed.startedBy !== token
      || !Number.isSafeInteger(slot.launch_requested_at))) throw Error('stage A stop identity mismatch');
    await this.admission.releaseStopped(id, token, slot.task_arn,
      state.medium_calibration ? observed.stopCode ?? 'UNAVAILABLE' : undefined);
  }
}

/** Scheduled independently of workers. It scans the dedicated cluster, including
 * PENDING tasks and tasks whose RunTask response was lost. Unknown tags fail shut. */
export async function watchdogTick(ecs: ECSClient, ledger: DurableAdmission, clusterArn: string, now: number,
  epochTask?: (arn: string) => Promise<'ACTIVE' | 'STOP_REQUESTED' | 'STOPPED'>,
  scientificTask?: (arn: string, tags: Readonly<Record<string, string>>) => Promise<'ACTIVE' | 'STOP_REQUESTED' | 'STOPPED'>,
  adaptiveTask?: (arn: string, tags: Readonly<Record<string, string>>, task: Readonly<Task>) => Promise<'ACTIVE' | 'STOP_REQUESTED' | 'STOPPED'>) {
  clock(now);
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(clusterArn)) throw new Error('invalid watchdog cluster');
  const states = new Map((await ledger.activeAdmissions()).map(s => [s.admission.work.experimentId, s]));
  const arns = new Set<string>();
  for (const desiredStatus of ['RUNNING', 'STOPPED'] as const) {
    let nextToken: string | undefined;
    const seen = new Set<string>();
    do { const page = await ecs.send(new ListTasksCommand({ cluster: clusterArn, desiredStatus, nextToken }));
      for (const arn of page.taskArns ?? []) arns.add(arn); nextToken = page.nextToken;
      if (nextToken) {
        if (seen.has(nextToken)) throw new Error('repeated watchdog inventory page');
        seen.add(nextToken);
      }
    } while (nextToken);
  }
  const failures: string[] = [], stopRequested: string[] = [];
  for (const arn of arns) {
    if (!arn.startsWith(clusterArn.replace(':cluster/', ':task/') + '/')) throw new Error('foreign task in inventory');
    try {
      const r = await ecs.send(new DescribeTasksCommand({ cluster: clusterArn, tasks: [arn], include: ['TAGS'] }));
      if (r.failures?.length || r.tasks?.length !== 1 || r.tasks[0].taskArn !== arn) throw new Error('incomplete task inventory');
      const task = r.tasks[0], tags: Record<string, string> = Object.create(null);
      for (const tag of task.tags ?? []) {
        if (!tag.key || typeof tag.value !== 'string' || Object.hasOwn(tags, tag.key)) throw new Error('ambiguous task tags');
        tags[tag.key] = tag.value;
      }
      // A dedicated family marker prevents stripped adaptive tags from falling
      // through to legacy accounting. Old handlers fail closed until upgraded.
      if (task.taskDefinitionArn?.includes(':task-definition/adaptive-rho-dev-adaptive-execution:') ||
        ['AdaptiveCampaignId','AdaptiveAttemptId','AdaptivePlanHash','AdaptiveDispatchHash','AdaptiveEpochId','AdaptiveConfigurationHash'].some(k=>Object.hasOwn(tags,k))) {
        if (!adaptiveTask) throw new Error('adaptive watchdog handler required');
        if (await adaptiveTask(arn,Object.freeze(tags),task)==='STOP_REQUESTED') stopRequested.push(arn);
        continue;
      }
      if (['ScientificCampaignId', 'ScientificAttemptId', 'ScientificConfigurationHash'].some(k => Object.hasOwn(tags, k))) {
        if (!scientificTask) throw new Error('scientific watchdog handler required');
        if (await scientificTask(arn, Object.freeze(tags)) === 'STOP_REQUESTED') stopRequested.push(arn);
        continue;
      }
      const state = states.get(tags.ExperimentId), a = state?.admission as Admission | undefined;
      const known = a?.clusterArn === clusterArn && a.work.configurationHash === tags.ConfigurationHash
        && state?.envelope_hash === tags.EnvelopeHash;
      const slot = known && uuid.test(tags.LaunchToken ?? '') ? await ledger.slot(tags.ExperimentId, tags.LaunchToken) : undefined;
      // Durable markers prevent stripped epoch tags from enabling legacy release.
      const epoch = ['EpochId', 'EpochExperimentId', 'EpochConfigurationHash', 'WirePlanHash', 'DispatchHash']
        .some(key => Object.hasOwn(tags, key)) || slot?.version !== undefined || slot?.epoch_id !== undefined;
      if (epoch) {
        if (!epochTask) throw new Error('epoch watchdog handler required');
        if (await epochTask(arn) === 'STOP_REQUESTED') stopRequested.push(arn);
        continue;
      }
      const medium = state?.medium_calibration;
      if (medium && (!known || !slot || medium.schemaVersion !== MEDIUM_CALIBRATION_STAGE_A
        || task.clusterArn !== clusterArn || task.taskDefinitionArn !== medium.taskDefinitionArn || task.startedBy !== tags.LaunchToken
        || (slot.task_arn !== undefined && slot.task_arn !== arn) || !Number.isSafeInteger(slot.launch_requested_at)))
        throw new Error('stage A task does not match the durable launch intent');
      if (task.lastStatus === 'STOPPED') {
        if (slot) {
          if (slot.status !== 'STOPPED') {
            await ledger.attach(tags.ExperimentId, tags.LaunchToken, arn);
            await ledger.releaseStopped(tags.ExperimentId, tags.LaunchToken, arn, medium ? task.stopCode ?? 'UNAVAILABLE' : undefined);
          }
        }
        continue;
      }
      const created = task.createdAt?.getTime();
      const retry = medium && usesRunningStopControl(tags.ExperimentId);
      const forceStop = !known || !created || state!.cancelled || await ledger.externallyCancelled(tags.ExperimentId)
        || now >= a!.deadline;
      const started = task.startedAt?.getTime();
      const timelyStart = retry && created && started && task.lastStatus === 'RUNNING'
        && started >= created && started - created <= MEDIUM_STOP_CONTROL_STARTUP_SECONDS * 1000 && started <= now * 1000;
      const runningControl = timelyStart && !forceStop && now * 1000 - started >= MEDIUM_STOP_CONTROL_RUNNING_SECONDS * 1000;
      const taskLimit = retry && !timelyStart ? MEDIUM_STOP_CONTROL_STARTUP_SECONDS : a?.envelope.taskDeadlineSeconds;
      if (forceStop || runningControl || (created && taskLimit !== undefined && now * 1000 - created >= taskLimit * 1000)) {
        // Expected control stops are per task. An emergency still cancels the whole run.
        if (!runningControl && known && (!medium || !state!.cancelled)) {
          await ledger.latch(tags.ExperimentId);
          if (medium) state!.cancelled = true;
        }
        const { first, requestedAt } = medium ? await ledger.claimMediumCalibrationStop(tags.ExperimentId, arn, now, Boolean(runningControl))
          : { first: true, requestedAt: await ledger.stopIntent(known ? tags.ExperimentId : 'unregistered-task', arn, now) };
        if (first) {
          await ecs.send(new StopTaskCommand({ cluster: clusterArn, task: arn, reason: 'Adaptive Rho bounded watchdog stop' }));
          stopRequested.push(arn);
        }
        if (now - requestedAt > (known ? a!.envelope.stopGraceSeconds : 120)) throw new Error('stop grace exceeded');
      }
    } catch { failures.push(arn); }
  }
  if (failures.length) throw new Error(`watchdog failures: ${failures.length}`);
  await ledger.recordHeartbeat(now);
  return { inspected: arns.size, stopRequested };
}
