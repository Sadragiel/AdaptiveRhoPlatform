import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { contentHash } from './cloud-worker-contract.js';
import { monthlyExecutionCap, RateSnapshot, reserveMonthly } from './execution-envelope.js';
import { CampaignEnvelopeV2, CampaignStateV2, createCampaignV2, cancelCampaignV2,
  reserveCampaignAttemptV2, attachCampaignTaskV2, releaseStoppedCampaignTaskV2 } from './scientific-campaign-v2.js';
import { ScientificStageV2, ScientificWorkV2, StageArtifactV2, parseStageArtifactV2, parseScientificBoundWorkV2 as parseScientificWorkV2, scientificStagesV2 } from './scientific-work-contract-v2.js';
import { inspectScientificInputsV2, parseStageManifestV2, StageManifestV2 } from './scientific-stage-inputs-v2.js';
import { parseScientificDispatchV2, ScientificDispatchV2 } from './scientific-dispatch-v2.js';
import { parseScientificExecutionReportV2 } from './scientific-execution-report-v2.js';
import { allocateValidatorBudgetV2, type ValidatorBudgetV2 } from './scientific-validator-budget-v2.js';
import { checkFinalizerWorkerWindowV2 } from './scientific-finalizer-profile-v2.js';
import { validatorGrantKeyV2 } from './scientific-validator-grant-key-v2.js';
import { allocateObserverBudgetV2, type ObserverBudgetV2 } from './scientific-observer-budget-v2.js';
import { checkScientificCampaignTimingV2 } from './scientific-smoke-timing-v2.js';
import { requireScientificPilotTimingV2 } from './scientific-pilot-timing-v2.js';
import { assertPilotMonitorItemBytes } from './scientific-pilot-monitor-items.js';

interface Registration { campaignId: string; configurationHash: string; envelope: CampaignEnvelopeV2;
  rates: RateSnapshot; deadline: number; registeredAt: number; month: string }
interface Snapshot { registration: Registration; state: CampaignStateV2; revision: number; canonical: string; digest: string }
const version = '14B.campaign-store.2';
const globalKey = { pk: 'EXECUTION_GLOBAL', sk: 'CAPACITY' };
function key(id: string) {
  if (typeof id !== 'string' || !/^v2-[a-zA-Z0-9][a-zA-Z0-9._-]{0,123}$/.test(id)) throw new Error('v2 campaign ID required');
  return { pk: `SCIENTIFIC_CAMPAIGN#${id}`, sk: 'STATE' };
}
function number(value: unknown, max: number): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > max) throw new Error('invalid persisted counter');
}
function encode(registration: Registration, state: CampaignStateV2): string { return JSON.stringify({ registration, state }); }
type Writes = NonNullable<TransactWriteCommandInput['TransactItems']>;
type Reader = (key: string, version: string) => Promise<Uint8Array>;
interface AcceptancePortsV2 { read: Reader; validatorHash: string;
  validate: (manifest: StageManifestV2, files: ReadonlyMap<string, Uint8Array>) => Promise<void> }
const resultVersion = '14B.stage-result.2', inputVersion = '14B.stage-input.2';
const claimVersion = '14B.scientific-worker-claim.3';
function legacyClaimKey(id: string, attempt: string) {
  return { pk: inputKey(id, attempt).pk, sk: `WORKER_CLAIM#${attempt}` };
}
function claimKey(id: string, attempt: string, stage: ScientificStageV2) {
  inputKey(id, attempt);
  if (!scientificStagesV2.includes(stage)) throw new Error('invalid claim stage');
  return { pk: `SCIENTIFIC_WORKER_CLAIM#${id}#${stage}`, sk: attempt };
}
function dispatchKey(id: string, attempt: string) { return { pk: inputKey(id, attempt).pk, sk: `DISPATCH#${attempt}` }; }
function resultKey(id: string, stage: ScientificStageV2) {
  if (!scientificStagesV2.includes(stage)) throw new Error('invalid result stage');
  return { pk: key(id).pk, sk: `STAGE_RESULT#${stage}` };
}
function inputKey(id: string, attempt: string) {
  if (typeof attempt !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(attempt)) throw new Error('invalid input attempt');
  return { pk: key(id).pk, sk: `INPUT_BINDING#${attempt}` };
}
function inputCanonical(work: ScientificWorkV2): string {
  return JSON.stringify({ version: inputVersion, campaignId: work.experiment_id, stage: work.task_class,
    configurationHash: work.configuration_hash, dependencies: work.dependencies,
    callbackTokenHash: work.callbackTokenHash });
}

/** Accounting persistence only: no workflow/lease/watchdog or RunTask authority.
 * No automatic write retries. An uncertain result is reconciled by inspect. */
export class ScientificCampaignStoreV2 {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string,
    private readonly clock = () => Math.floor(Date.now() / 1000)) {}
  private async get(k: { pk: string; sk: string }) {
    return (await this.client.send(new GetCommand({ TableName: this.table, Key: k, ConsistentRead: true }))).Item;
  }
  private async write(items: Writes) {
    if (await this.client.config.maxAttempts() !== 1) throw new Error('write retries must be disabled');
    await this.client.send(new TransactWriteCommand({ TransactItems: items }));
  }
  async register(campaignId: string, configurationHash: string, envelope: CampaignEnvelopeV2,
    rates: RateSnapshot, deadline: number): Promise<void> {
    envelope = structuredClone(envelope); rates = structuredClone(rates);
    const k = key(campaignId), now = this.clock();
    if (!/^sha256:[a-f0-9]{64}$/.test(configurationHash)) throw new Error('invalid configuration hash');
    if (envelope.pilotTiming !== undefined) requireScientificPilotTimingV2(envelope.pilotTiming, campaignId, configurationHash);
    const state = createCampaignV2(campaignId, envelope, rates, now, deadline);
    const month = new Date(now * 1000).toISOString().slice(0, 7);
    if (deadline > now + 86400 || new Date(deadline * 1000).toISOString().slice(0, 7) !== month) throw new Error('invalid campaign month/deadline');
    const monthKey = { pk: `MONTH#${month}`, sk: 'EXECUTION_RESERVATIONS' };
    const prior = await this.get(monthKey), amount = prior?.reserved_micro_usd ?? 0;
    if (prior && !Object.hasOwn(prior, 'reserved_micro_usd')) throw new Error('malformed monthly counter');
    const hasCap = !!prior && Object.hasOwn(prior, 'cap_micro_usd');
    const cap = monthlyExecutionCap(prior?.cap_micro_usd);
    number(amount, cap); reserveMonthly(amount, state.reservedMicroUsd, cap);
    const registration = { campaignId, configurationHash, envelope, rates, deadline, registeredAt: now, month };
    // Recheck after the monthly read, rather than admit an already expired request.
    createCampaignV2(campaignId, envelope, rates, this.clock(), deadline);
    const canonical = encode(registration, state);
    const item = { ...k, version, revision: 0, canonical, digest: contentHash(Buffer.from(canonical)) };
    if (envelope.pilotTiming?.version === '14B.pilot-timing.3') {
      // Qualify the largest future state before charging any reservation. A
      // later attachment or stop must still fit even at all eight attempts.
      const attempts = Array.from({ length: envelope.maxTaskStarts }, () => ({
        id: 'a'.repeat(128), stage: 'generation' as const,
        taskArn: 'arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/' + 'a'.repeat(32),
        stopped: false,
      }));
      assertPilotMonitorItemBytes('campaign', { ...item, revision: Number.MAX_SAFE_INTEGER,
        canonical: encode(registration, { ...state, attempts }) });
    }
    await this.write([
      { Update: { TableName: this.table, Key: monthKey, UpdateExpression: 'ADD reserved_micro_usd :delta',
        ConditionExpression: prior ? `reserved_micro_usd = :prior AND ${hasCap ? 'cap_micro_usd = :cap' : 'attribute_not_exists(cap_micro_usd)'}` : 'attribute_not_exists(pk)',
        ExpressionAttributeValues: { ':delta': state.reservedMicroUsd,
          ...(prior ? { ':prior': amount } : {}), ...(hasCap ? { ':cap': cap } : {}) } } },
      // Claim the shared admission identity too. Legacy insert-only admission
      // cannot subsequently debit this same logical campaign a second time.
      { Put: { TableName: this.table, Item: { pk: `ADMISSION#${campaignId}`, sk: 'STATE',
        kind: 'SCIENTIFIC_CAMPAIGN_V2', registration_hash: contentHash(Buffer.from(JSON.stringify(registration))) },
        ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: item,
        ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  }
  async inspect(campaignId: string): Promise<Snapshot> {
    const row = await this.get(key(campaignId));
    if (!row || row.version !== version || typeof row.canonical !== 'string' || Buffer.byteLength(row.canonical) > 64 * 1024
      || row.digest !== contentHash(Buffer.from(row.canonical))) throw new Error('campaign record absent/corrupt');
    number(row.revision, Number.MAX_SAFE_INTEGER - 1);
    const { registration: r, state } = JSON.parse(row.canonical) as { registration: Registration; state: CampaignStateV2 };
    if (r.envelope.pilotTiming !== undefined) requireScientificPilotTimingV2(r.envelope.pilotTiming, campaignId, r.configurationHash);
    if (r.envelope.pilotTiming?.version === '14B.pilot-timing.3') assertPilotMonitorItemBytes('campaign', row);
    const initial = createCampaignV2(r.campaignId, r.envelope, r.rates, r.registeredAt, r.deadline);
    cancelCampaignV2(state); // full pure-state validation, without mutating persisted cancellation
    if (r.campaignId !== campaignId || state.campaignId !== campaignId || state.envelopeHash !== initial.envelopeHash
      || state.reservedMicroUsd !== initial.reservedMicroUsd || state.deadline !== initial.deadline
      || !/^sha256:[a-f0-9]{64}$/.test(r.configurationHash)
      || r.month !== new Date(r.registeredAt * 1000).toISOString().slice(0, 7)
      || r.deadline > r.registeredAt + 86400
      || r.month !== new Date(r.deadline * 1000).toISOString().slice(0, 7)) throw new Error('campaign binding corrupt');
    return { registration: r, state, revision: row.revision, canonical: row.canonical, digest: row.digest };
  }
  /** Allocate within already-debited campaign overhead before any task starts.
   * No additional monthly debit/refund; grant insert and state fence are atomic.
   * Caller must supply reviewed rates and verify actual Lambda memory/timeout/pins. */
  async fundValidatorGrant(campaignId: string, configurationHash: string, plan: ValidatorBudgetV2,
    observer?: { plan: ObserverBudgetV2; remainingServicesMicroUsd: number }): Promise<string> {
    plan = structuredClone(plan);
    observer = observer === undefined ? undefined : structuredClone(observer);
    const before = await this.inspect(campaignId);
    if (before.registration.configurationHash !== configurationHash || before.state.cancelled
      || before.state.attempts.length || this.clock() >= before.state.deadline)
      throw new Error('validator funding requires inactive-start campaign');
    checkFinalizerWorkerWindowV2(plan.finalizer, before.registration.envelope);
    const allocation = allocateValidatorBudgetV2(plan, before.registration.envelope.overheadMicroUsd, before.state.deadline);
    const grantHash = contentHash(Buffer.from(JSON.stringify([campaignId, configurationHash, allocation.planHash])));
    const extras: Writes = [];
    if (observer) {
      checkScientificCampaignTimingV2(before.registration.envelope,campaignId,configurationHash);
      // Partition the existing other-overhead allowance, not a second debit.
      // The remainder must cover parent/companion/storage/other reviewed costs.
      const remainder = observer.remainingServicesMicroUsd;
      if (!Number.isSafeInteger(remainder) || remainder < 1 || remainder >= plan.otherOverheadMicroUsd)
        throw new Error('observer requires positive disjoint remaining-service reserve');
      if (observer.plan.functionArn.split(':')[4] !== plan.functionArn.split(':')[4]
        || observer.plan.functionArn.split(':')[4] !== plan.finalizer.functionArn.split(':')[4])
        throw new Error('observer funding account mismatch');
      const available = plan.otherOverheadMicroUsd - remainder;
      const observerAllocation = allocateObserverBudgetV2(observer.plan, available, before.state.deadline);
      extras.push({ Put: { TableName: this.table, Item: {
        pk: `SCIENTIFIC_OBSERVER_GRANT#${campaignId}`, sk: 'OBSERVER_GRANT',
        version: '14B.observer-grant.2', configuration_hash: configurationHash,
        plan_hash: observerAllocation.planHash, reserved_micro_usd: observerAllocation.reservedMicroUsd,
        funded: true, cancelled: false, deadline: before.state.deadline,
        validator_grant_hash: grantHash, available_micro_usd: available,
        remaining_services_micro_usd: remainder, plan: observer.plan, allocation: observerAllocation,
      }, ConditionExpression: 'attribute_not_exists(pk)' } });
    }
    const pk = key(campaignId).pk;
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: { pk, sk: 'STATE' },
        ConditionExpression: 'revision = :revision AND digest = :digest AND canonical = :canonical',
        ExpressionAttributeValues: { ':revision': before.revision, ':digest': before.digest, ':canonical': before.canonical } } },
      { Put: { TableName: this.table, Item: { ...validatorGrantKeyV2(campaignId), grant_hash: grantHash,
        configuration_hash: configurationHash, funded: true, cancelled: false, slots: 6,
        deadline: before.state.deadline, allocation, plan }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ...extras,
    ]);
    return grantHash;
  }
  private async commit(before: Snapshot, state: CampaignStateV2, capacityDelta: -1 | 0 | 1, extras: Writes = []): Promise<void> {
    if (JSON.stringify(before.state) === JSON.stringify(state)) return;
    const writes: Writes = [...extras];
    writes.push({ ConditionCheck: { TableName: this.table, Key: { pk: `ADMISSION#${state.campaignId}`, sk: 'STATE' },
      ConditionExpression: '#kind = :kind AND registration_hash = :hash',
      ExpressionAttributeNames: { '#kind': 'kind' }, ExpressionAttributeValues: {
        ':kind': 'SCIENTIFIC_CAMPAIGN_V2', ':hash': contentHash(Buffer.from(JSON.stringify(before.registration))) } } });
    if (capacityDelta) {
      const prior = await this.get(globalKey), active = prior?.active ?? 0;
      if (prior && !Object.hasOwn(prior, 'active')) throw new Error('malformed global capacity');
      number(active, 2); number(active + capacityDelta, 2);
      writes.push({ Update: { TableName: this.table, Key: globalKey, UpdateExpression: 'ADD active :delta',
        ConditionExpression: prior ? 'active = :prior' : 'attribute_not_exists(pk)',
        ExpressionAttributeValues: { ':delta': capacityDelta, ...(prior ? { ':prior': active } : {}) } } });
    }
    const canonical = encode(before.registration, state);
    if (capacityDelta === 1) {
      const attempt = state.attempts[state.attempts.length - 1], r = before.registration;
      reserveCampaignAttemptV2(before.state, r.envelope, r.rates, this.clock(), attempt.id, attempt.stage);
      // Reciprocal of adaptive admission's parent CAS. Covers BOTH reserve APIs;
      // the fixed-two execution/reduction route cannot race an opted-in parent.
      if (['execution', 'reduction'].includes(attempt.stage)) writes.push({ ConditionCheck: {
        TableName: this.table, Key: { pk: key(state.campaignId).pk, sk: 'ADAPTIVE_BINDING' },
        ConditionExpression: 'attribute_not_exists(pk)',
      } });
    }
    const item = { ...key(state.campaignId), version, revision: before.revision + 1,
      canonical, digest: contentHash(Buffer.from(canonical)) };
    if (before.registration.envelope.pilotTiming?.version === '14B.pilot-timing.3') assertPilotMonitorItemBytes('campaign', item);
    writes.push({ Put: { TableName: this.table, Item: item,
      ConditionExpression: '#v = :version AND revision = :revision AND digest = :digest',
      ExpressionAttributeNames: { '#v': 'version' },
      ExpressionAttributeValues: { ':version': version, ':revision': before.revision, ':digest': before.digest } } });
    await this.write(writes);
  }
  async reserve(campaignId: string, attempt: string, stage: ScientificStageV2): Promise<{ created: boolean }> {
    const before = await this.inspect(campaignId), r = before.registration;
    const result = reserveCampaignAttemptV2(before.state, r.envelope, r.rates, this.clock(), attempt, stage);
    if (result.created) await this.commit(before, result.state, 1);
    return { created: result.created };
  }
  async attach(campaignId: string, attempt: string, taskArn: string): Promise<void> {
    const before = await this.inspect(campaignId);
    await this.commit(before, attachCampaignTaskV2(before.state, attempt, taskArn), 0);
  }
  async releaseStopped(campaignId: string, attempt: string, observation: { taskArn: string; lastStatus: 'STOPPED' }): Promise<void> {
    const before = await this.inspect(campaignId);
    const next = releaseStoppedCampaignTaskV2(before.state, attempt, observation);
    await this.commit(before, next, before.state.attempts.find(a => a.id === attempt)!.stopped ? 0 : -1);
  }
  async cancel(campaignId: string): Promise<void> {
    const before = await this.inspect(campaignId);
    await this.commit(before, cancelCampaignV2(before.state), 0);
  }
  async bindWorkflow(campaignId: string, configurationHash: string, executionArn: string): Promise<void> {
    const before = await this.inspect(campaignId);
    if (!/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}$/.test(executionArn)
      || /[\r\n]/.test(executionArn) || before.registration.configurationHash !== configurationHash
      || before.state.cancelled || this.clock() >= before.state.deadline || before.state.attempts.length)
      throw new Error('workflow requires fresh active campaign');
    const canonical = JSON.stringify({ campaignId, configurationHash, executionArn });
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(campaignId),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { Put: { TableName: this.table, Item: { pk: key(campaignId).pk, sk: 'WORKFLOW', version: '14B.scientific-workflow.2',
        canonical, digest: contentHash(Buffer.from(canonical)) }, ConditionExpression: 'attribute_not_exists(pk)' } }
    ]);
  }
  async inspectWorkflow(campaignId: string, configurationHash: string, executionArn: string): Promise<void> {
    const canonical = JSON.stringify({ campaignId, configurationHash, executionArn });
    const row = await this.get({ pk: key(campaignId).pk, sk: 'WORKFLOW' });
    if (!row || row.version !== '14B.scientific-workflow.2' || row.canonical !== canonical
      || row.digest !== contentHash(Buffer.from(canonical))) throw new Error('workflow binding mismatch');
  }
  async completed(campaignId: string, stage: ScientificStageV2): Promise<StageArtifactV2> {
    const r = await this.get(resultKey(campaignId, stage));
    if (!r || r.version !== resultVersion || typeof r.canonical !== 'string' || Buffer.byteLength(r.canonical) > 16384
      || r.digest !== contentHash(Buffer.from(r.canonical))) throw new Error('accepted result absent/corrupt');
    const value = JSON.parse(r.canonical);
    const artifact = parseStageArtifactV2(value.artifact, campaignId, value.artifact?.configuration_hash, stage);
    if (r.artifact_canonical !== JSON.stringify(artifact) || !/^sha256:[a-f0-9]{64}$/.test(value.validatorHash)
      || !/^sha256:[a-f0-9]{64}$/.test(value.inputDigest)) throw new Error('accepted result binding corrupt');
    return artifact;
  }
  /** One-shot permission to send an accepted artifact to the bound workflow.
   * A lost committed reply MUST NOT be retried or inspected then resent. */
  async claimStageCallback(body: string, stage: ScientificStageV2, executionArn: string): Promise<StageArtifactV2> {
    const work = parseScientificWorkV2(body, stage), before = await this.inspect(work.experiment_id);
    void work.taskToken; // worker hashes cannot claim callback intents
    await this.inspectWorkflow(work.experiment_id, work.configuration_hash, executionArn);
    const artifact = await this.completed(work.experiment_id, stage);
    const record = await this.get(resultKey(work.experiment_id, stage));
    if (!record || typeof record.canonical !== 'string' || record.version !== resultVersion
      || contentHash(Buffer.from(record.canonical)) !== record.digest) throw new Error('callback result corrupt');
    const result = JSON.parse(record.canonical), inputDigest = contentHash(Buffer.from(inputCanonical(work)));
    if (JSON.stringify(result.artifact) !== JSON.stringify(artifact) || artifact.configuration_hash !== work.configuration_hash
      || (stage === 'execution' ? !Array.isArray(result.members) || !result.members.length
        || result.members.some((m: any) => m.inputDigest !== inputDigest)
        || result.inputDigest !== contentHash(Buffer.from(JSON.stringify(result.members))) : result.inputDigest !== inputDigest))
      throw new Error('callback input/result mismatch');
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || before.state.cancelled || now >= before.state.deadline
      || before.registration.configurationHash !== work.configuration_hash
      || !before.state.attempts.some(a => a.stage === stage)
      || before.state.attempts.some(a => a.stage === stage && !a.stopped)) throw new Error('inactive callback campaign');
    const workflowCanonical = JSON.stringify({ campaignId: work.experiment_id, configurationHash: work.configuration_hash, executionArn });
    const canonical = JSON.stringify({ artifact, inputDigest, workflowDigest: contentHash(Buffer.from(workflowCanonical)) });
    await this.write([...this.dependencyGuards(work),
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { ConditionCheck: { TableName: this.table, Key: { pk: key(work.experiment_id).pk, sk: 'WORKFLOW' },
        ConditionExpression: '#v = :v AND canonical = :c', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': '14B.scientific-workflow.2', ':c': workflowCanonical } } },
      { ConditionCheck: { TableName: this.table, Key: resultKey(work.experiment_id, stage),
        ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': resultVersion, ':d': record.digest } } },
      { Put: { TableName: this.table, Item: { pk: key(work.experiment_id).pk, sk: `CALLBACK_INTENT#${stage}`,
        version: '14B.scientific-callback.2', canonical, digest: contentHash(Buffer.from(canonical)) },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ]);
    return artifact;
  }
  private dependencyGuards(work: ScientificWorkV2): Writes {
    return work.dependencies.map(ref => ({ ConditionCheck: { TableName: this.table, Key: resultKey(work.experiment_id, ref.stage),
      ConditionExpression: '#v = :v AND artifact_canonical = :ref', ExpressionAttributeNames: { '#v': 'version' },
      ExpressionAttributeValues: { ':v': resultVersion, ':ref': JSON.stringify(ref) } } }));
  }
  private async binding(work: ScientificWorkV2, attempt: string): Promise<{ canonical: string; digest: string }> {
    const r = await this.get(inputKey(work.experiment_id, attempt)), canonical = inputCanonical(work);
    if (!r || r.version !== inputVersion || r.canonical !== canonical || r.digest !== contentHash(Buffer.from(canonical)))
      throw new Error('attempt input binding absent/mismatched');
    return { canonical, digest: r.digest };
  }
  /** Pin approved host parameters before task attachment; not a RunTask grant. */
  async bindDispatch(body: string, stage: ScientificStageV2, attempt: string, value: ScientificDispatchV2, read: Reader) {
    const work = parseScientificWorkV2(body, stage), dispatch = parseScientificDispatchV2(value, work);
    const before = await this.inspect(work.experiment_id), binding = await this.binding(work, attempt);
    const owner = before.state.attempts.find(a => a.id === attempt);
    const bytes = await read(dispatch.settings.key, dispatch.settings.version_id);
    if (bytes.byteLength !== dispatch.settings.bytes || contentHash(bytes) !== dispatch.settings.sha256) throw new Error('dispatch settings mismatch');
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || dispatch.deadline <= now || dispatch.deadline > before.state.deadline
      || dispatch.deadline - now > before.registration.envelope.stages[stage].taskDeadlineSeconds
      || dispatch.image_digest !== before.registration.envelope.stages[stage].imageDigest || before.state.cancelled
      || !owner || owner.stage !== stage || owner.stopped || owner.taskArn !== null)
      throw new Error('dispatch requires active unlaunched reservation');
    const canonical = JSON.stringify({ dispatch, inputDigest: binding.digest });
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { ConditionCheck: { TableName: this.table, Key: inputKey(work.experiment_id, attempt),
        ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': inputVersion, ':d': binding.digest } } },
      { ConditionCheck: { TableName: this.table, Key: claimKey(work.experiment_id, attempt, stage), ConditionExpression: 'attribute_not_exists(pk)' } },
      { ConditionCheck: { TableName: this.table, Key: legacyClaimKey(work.experiment_id, attempt), ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: { ...dispatchKey(work.experiment_id, attempt),
        version: dispatch.version, canonical, digest: contentHash(Buffer.from(canonical)) }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  }
  async inspectDispatch(body: string, stage: ScientificStageV2, attempt: string) {
    const work = parseScientificWorkV2(body, stage), binding = await this.binding(work, attempt);
    const record = await this.get(dispatchKey(work.experiment_id, attempt));
    if (!record || record.version !== '14B.scientific-dispatch.2' || typeof record.canonical !== 'string'
      || Buffer.byteLength(record.canonical) > 16384 || contentHash(Buffer.from(record.canonical)) !== record.digest)
      throw new Error('dispatch absent/corrupt');
    const value = JSON.parse(record.canonical), dispatch = parseScientificDispatchV2(value.dispatch, work);
    if (value.inputDigest !== binding.digest || JSON.stringify({ dispatch, inputDigest: binding.digest }) !== record.canonical)
      throw new Error('dispatch input binding mismatch');
    return Object.freeze({ dispatch, digest: record.digest as string, inputDigest: binding.digest });
  }
  /** Token-free read for the independent watchdog; no worker execution grant. */
  async watchdogBinding(campaignId: string, attempt: string) {
    const value = await this.dispatchBinding(campaignId, attempt);
    if (!value.owner.taskArn) throw new Error('watchdog requires attached attempt');
    return value;
  }
  /** Token-free dispatch inspection also supports unresolved launch attempts. */
  async dispatchBinding(campaignId: string, attempt: string) {
    const snapshot = await this.inspect(campaignId), owner = snapshot.state.attempts.find(a => a.id === attempt);
    if (!owner) throw new Error('dispatch requires reserved attempt');
    const input = await this.get(inputKey(campaignId, attempt)), record = await this.get(dispatchKey(campaignId, attempt));
    if (!input || input.version !== inputVersion || typeof input.canonical !== 'string' || input.canonical.length > 16384
      || contentHash(Buffer.from(input.canonical)) !== input.digest
      || !record || record.version !== '14B.scientific-dispatch.2' || typeof record.canonical !== 'string'
      || record.canonical.length > 16384 || contentHash(Buffer.from(record.canonical)) !== record.digest)
      throw new Error('watchdog binding absent/corrupt');
    const binding = JSON.parse(input.canonical), value = JSON.parse(record.canonical);
    if (binding.version !== inputVersion || binding.campaignId !== campaignId || binding.stage !== owner.stage
      || binding.configurationHash !== snapshot.registration.configurationHash || value.inputDigest !== input.digest)
      throw new Error('watchdog input mismatch');
    const dispatch = parseScientificDispatchV2(value.dispatch, { experiment_id: campaignId,
      configuration_hash: snapshot.registration.configurationHash, task_class: owner.stage });
    if (dispatch.image_digest !== snapshot.registration.envelope.stages[owner.stage].imageDigest
      || dispatch.deadline > snapshot.state.deadline) throw new Error('watchdog dispatch mismatch');
    return { snapshot, owner, dispatch, dispatchDigest: record.digest as string };
  }
  /** One acknowledged insert permits one launch submission; a lost response is
   * never permission to resend. Contains no callback token or new budget debit. */
  async claimLaunch(body: string, stage: ScientificStageV2, attempt: string, executionArn: string, launchToken: string) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(launchToken)) throw new Error('invalid launch token');
    const work = parseScientificWorkV2(body, stage);
    void work.taskToken; // launch authorization is controller-only, not worker view
    await this.inspectWorkflow(work.experiment_id, work.configuration_hash, executionArn);
    const input = await this.inspectDispatch(body, stage, attempt);
    const b = await this.dispatchBinding(work.experiment_id, attempt), now = this.clock();
    if (b.dispatchDigest !== input.digest || b.owner.stage !== stage || b.owner.taskArn || b.owner.stopped
      || b.snapshot.state.cancelled || !Number.isSafeInteger(now) || now < 0
      || now >= b.snapshot.state.deadline || now >= b.dispatch.deadline) throw new Error('launch requires active unlaunched binding');
    const canonical = JSON.stringify({ launchToken, dispatchDigest: b.dispatchDigest });
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': b.snapshot.revision, ':d': b.snapshot.digest } } },
      { ConditionCheck: { TableName: this.table, Key: dispatchKey(work.experiment_id, attempt),
        ConditionExpression: 'digest = :d', ExpressionAttributeValues: { ':d': b.dispatchDigest } } },
      { Put: { TableName: this.table, Item: { pk: key(work.experiment_id).pk, sk: `LAUNCH_INTENT#${attempt}`,
        version: '14B.scientific-launch.2', canonical, digest: contentHash(Buffer.from(canonical)) },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ]);
    return Object.freeze({ launchToken, dispatchDigest: b.dispatchDigest, dispatch: b.dispatch });
  }
  /** Reading an intent authorizes reconciliation, NEVER a fresh launch. */
  async inspectLaunch(campaignId: string, attempt: string) {
    const binding = await this.dispatchBinding(campaignId, attempt);
    const r = await this.get({ pk: key(campaignId).pk, sk: `LAUNCH_INTENT#${attempt}` });
    if (!r || r.version !== '14B.scientific-launch.2' || typeof r.canonical !== 'string'
      || r.canonical.length > 1024 || contentHash(Buffer.from(r.canonical)) !== r.digest) throw new Error('launch intent absent/corrupt');
    const value = JSON.parse(r.canonical);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.launchToken)
      || value.dispatchDigest !== binding.dispatchDigest
      || r.canonical !== JSON.stringify({ launchToken: value.launchToken, dispatchDigest: value.dispatchDigest }))
      throw new Error('launch intent binding mismatch');
    return { ...binding, launchToken: value.launchToken as string };
  }
  /** Derive the worker envelope from immutable input binding, without exposing
   * the callback capability to ECS overrides, S3 or the worker process. */
  async workerBody(campaignId: string, attempt: string): Promise<string> {
    const b = await this.dispatchBinding(campaignId, attempt);
    const row = await this.get(inputKey(campaignId, attempt));
    if (!row || typeof row.canonical !== 'string' || contentHash(Buffer.from(row.canonical)) !== row.digest)
      throw new Error('worker input binding corrupt');
    const input = JSON.parse(row.canonical);
    const body = JSON.stringify({ schema_version: '2.0.0', task_class: b.owner.stage, experiment_id: campaignId,
      configuration_hash: b.snapshot.registration.configurationHash, dependencies: input.dependencies,
      callback_token_hash: input.callbackTokenHash });
    const work = parseScientificWorkV2(body, b.owner.stage);
    if (inputCanonical(work) !== row.canonical) throw new Error('worker view differs from binding');
    return body;
  }
  /** Durable stop intent before StopTask. Repeated requests reuse the first time. */
  async stopIntent(campaignId: string, attempt: string, taskArn: string, now: number): Promise<number> {
    const before = await this.inspect(campaignId), owner = before.state.attempts.find(a => a.id === attempt);
    if (!owner || owner.taskArn !== taskArn || !taskArn || !before.state.cancelled || !Number.isSafeInteger(now) || now < 0)
      throw new Error('stop intent requires cancelled attached campaign');
    const k = { pk: inputKey(campaignId, attempt).pk, sk: `STOP_INTENT#${attempt}` }, prior = await this.get(k);
    if (prior) {
      if (prior.version !== '14B.scientific-stop.2' || prior.taskArn !== taskArn || !Number.isSafeInteger(prior.requestedAt)
        || prior.requestedAt < 0 || prior.requestedAt > now) throw new Error('stop intent corrupt');
      return prior.requestedAt;
    }
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(campaignId),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { Put: { TableName: this.table, Item: { ...k, version: '14B.scientific-stop.2', taskArn, requestedAt: now },
        ConditionExpression: 'attribute_not_exists(pk)' } }
    ]);
    return now;
  }
  /** One-shot claim. Lost committed reply must not start/restart a process. */
  async claimWorker(body: string, stage: ScientificStageV2, attempt: string, taskArn: string): Promise<void> {
    const work = parseScientificWorkV2(body, stage), before = await this.inspect(work.experiment_id);
    const binding = await this.binding(work, attempt), owner = before.state.attempts.find(a => a.id === attempt);
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= before.state.deadline || before.state.cancelled
      || !owner || owner.stage !== stage || owner.stopped || owner.taskArn !== taskArn || !taskArn)
      throw new Error('inactive/mismatched worker attempt');
    const canonical = JSON.stringify({ taskArn, inputDigest: binding.digest });
    const item = { ...claimKey(work.experiment_id, attempt, stage), version: claimVersion,
      canonical, digest: contentHash(Buffer.from(canonical)) };
    if (before.registration.envelope.pilotTiming?.version === '14B.pilot-timing.3') assertPilotMonitorItemBytes('claim', item);
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { ConditionCheck: { TableName: this.table, Key: inputKey(work.experiment_id, attempt),
        ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': inputVersion, ':d': binding.digest } } },
      { ConditionCheck: { TableName: this.table, Key: resultKey(work.experiment_id, stage), ConditionExpression: 'attribute_not_exists(pk)' } },
      { ConditionCheck: { TableName: this.table, Key: legacyClaimKey(work.experiment_id, attempt), ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  }
  /** Read-only reconciliation. Existence is NEVER permission to rerun. */
  async inspectWorkerClaim(body: string, stage: ScientificStageV2, attempt: string, taskArn: string) {
    const work = parseScientificWorkV2(body, stage), binding = await this.binding(work, attempt);
    const canonical = JSON.stringify({ taskArn, inputDigest: binding.digest });
    const record = await this.get(claimKey(work.experiment_id, attempt, stage)), digest = contentHash(Buffer.from(canonical));
    if (!record || record.version !== claimVersion || record.canonical !== canonical || record.digest !== digest)
      throw new Error('worker claim absent/mismatched');
    return Object.freeze({ digest });
  }
  /** Insert-only per-attempt handoff. Never accepts a stage, releases capacity,
   * retries a worker, or sends a callback. Object bytes remain untrusted. */
  async recordExecutionReport(body: string, attempt: string, taskArn: string, proposed: unknown): Promise<void> {
    const work = parseScientificWorkV2(body, 'execution');
    const report = parseScientificExecutionReportV2(proposed, work.experiment_id, work.configuration_hash);
    const before = await this.inspect(work.experiment_id);
    const owner = before.state.attempts.find(a => a.id === attempt), now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= before.state.deadline || before.state.cancelled
      || !owner || owner.stage !== 'execution' || owner.stopped || !taskArn || owner.taskArn !== taskArn)
      throw new Error('inactive/mismatched execution report attempt');
    const claim = await this.inspectWorkerClaim(body, 'execution', attempt, taskArn);
    if (this.clock() >= before.state.deadline) throw new Error('execution report deadline expired');
    const canonical = JSON.stringify({ taskArn, claimDigest: claim.digest, report });
    const k = claimKey(work.experiment_id, attempt, 'execution');
    await this.write([
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :r AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':r': before.revision, ':d': before.digest } } },
      { ConditionCheck: { TableName: this.table, Key: k,
        ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': claimVersion, ':d': claim.digest } } },
      { Put: { TableName: this.table, Item: { pk: k.pk, sk: `RESULT#${attempt}`,
        version: '14B.execution-report.2', canonical, digest: contentHash(Buffer.from(canonical)) },
        ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  }
  /** Lost committed responses are reconciled read-only, never rerun. Reading
   * after STOPPED is intentional; the coordinator still verifies actual STOPPED,
   * immutable bytes, full ancestry and mathematics before aggregate acceptance. */
  async inspectExecutionReport(body: string, attempt: string, taskArn: string) {
    const work = parseScientificWorkV2(body, 'execution');
    const claim = await this.inspectWorkerClaim(body, 'execution', attempt, taskArn);
    const k = claimKey(work.experiment_id, attempt, 'execution');
    const row = await this.get({ pk: k.pk, sk: `RESULT#${attempt}` });
    if (!row) throw new Error('execution report absent');
    if (row.version !== '14B.execution-report.2' || typeof row.canonical !== 'string'
      || Buffer.byteLength(row.canonical) > 8192 || contentHash(Buffer.from(row.canonical)) !== row.digest)
      throw new Error('execution report corrupt');
    const value = JSON.parse(row.canonical);
    const report = parseScientificExecutionReportV2(value.report, work.experiment_id, work.configuration_hash);
    if (row.canonical !== JSON.stringify({ taskArn, claimDigest: claim.digest, report }))
      throw new Error('execution report claim mismatch');
    return Object.freeze({ report, digest: row.digest as string, claimDigest: claim.digest });
  }
  /** Verified accounting reservation. Still not a dispatch/workflow/lease grant. */
  async reserveInputs(body: string, stage: ScientificStageV2, attempt: string, read: Reader): Promise<{ created: boolean }> {
    const work = parseScientificWorkV2(body, stage);
    const proof = await inspectScientificInputsV2(body, stage, { campaign: this, completed: this.completed.bind(this), read }, this.clock);
    const before = await this.inspect(work.experiment_id), r = before.registration;
    if (proof.campaignRevision !== before.revision || proof.campaignDigest !== before.digest) throw new Error('input proof stale');
    const result = reserveCampaignAttemptV2(before.state, r.envelope, r.rates, this.clock(), attempt, stage);
    if (!result.created) { await this.binding(work, attempt); return { created: false }; }
    if (stage !== 'execution' && before.state.attempts.some(a => a.stage === stage && !a.stopped)) throw new Error('stage already active');
    const canonical = inputCanonical(work);
    const item = { ...inputKey(work.experiment_id, attempt), version: inputVersion,
      canonical, digest: contentHash(Buffer.from(canonical)) };
    if (r.envelope.pilotTiming?.version === '14B.pilot-timing.3') assertPilotMonitorItemBytes('binding', item);
    await this.commit(before, result.state, 1, [ ...this.dependencyGuards(work),
      { ConditionCheck: { TableName: this.table, Key: resultKey(work.experiment_id, stage), ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
    return { created: true };
  }
  /** Validator must come from trusted host configuration, never queue data.
   * It must independently check scientific semantics. No default/no-op validator.
   * Execution aggregate completion intentionally requires a separate adapter. */
  async acceptStageResult(body: string, stage: ScientificStageV2, attempt: string, proposed: StageArtifactV2,
    ports: AcceptancePortsV2): Promise<void> {
    if (stage === 'execution') throw new Error('execution requires aggregate completion');
    return this.acceptResult(body, stage, attempt, proposed, ports);
  }
  /** Controller-only aggregate acceptance. Every execution reservation must be
   * attached, STOPPED and claimed against this exact input. Missing/uncertain
   * pre-claim attempts require reconciliation, never omission or refund. */
  async acceptExecutionAggregate(body: string, proposed: StageArtifactV2, ports: AcceptancePortsV2): Promise<void> {
    return this.acceptResult(body, 'execution', null, proposed, ports);
  }
  private async acceptResult(body: string, stage: ScientificStageV2, attempt: string | null, proposed: StageArtifactV2,
    ports: AcceptancePortsV2): Promise<void> {
    if (!ports || typeof ports.validate !== 'function' || !/^sha256:[a-f0-9]{64}$/.test(ports.validatorHash)) throw new Error('trusted validator required');
    const work = parseScientificWorkV2(body, stage), artifact = parseStageArtifactV2(proposed, work.experiment_id, work.configuration_hash, stage);
    const proof = await inspectScientificInputsV2(body, stage, { campaign: this, completed: this.completed.bind(this), read: ports.read }, this.clock);
    const before = await this.inspect(work.experiment_id);
    if (before.revision !== proof.campaignRevision || before.digest !== proof.campaignDigest) throw new Error('completion proof stale');
    const owners = before.state.attempts.filter(a => a.stage === stage && (attempt === null || a.id === attempt));
    if (!owners.length || owners.some(a => !a.stopped || !a.taskArn)
      || before.state.attempts.some(a => a.stage === stage && !a.stopped)) throw new Error('stage workers not stopped');
    const members = [];
    const memberGuards: Writes = [];
    for (const owner of owners) {
      const binding = await this.binding(work, owner.id);
      const claim = await this.inspectWorkerClaim(body, stage, owner.id, owner.taskArn!);
      members.push({ attempt: owner.id, taskArn: owner.taskArn!, inputDigest: binding.digest, claimDigest: claim.digest });
      memberGuards.push(
        { ConditionCheck: { TableName: this.table, Key: claimKey(work.experiment_id, owner.id, stage),
          ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
          ExpressionAttributeValues: { ':v': claimVersion, ':d': claim.digest } } },
        { ConditionCheck: { TableName: this.table, Key: inputKey(work.experiment_id, owner.id),
          ConditionExpression: '#v = :v AND digest = :d', ExpressionAttributeNames: { '#v': 'version' },
          ExpressionAttributeValues: { ':v': inputVersion, ':d': binding.digest } } });
    }
    const manifest = parseStageManifestV2(await ports.read(artifact.key, artifact.version_id), artifact,
      before.registration.envelope.stages[stage].imageDigest, work.dependencies);
    const files = new Map<string, Uint8Array>();
    for (const file of manifest.files) {
      const bytes = await ports.read(file.key, file.version_id);
      if (bytes.byteLength !== file.bytes || contentHash(bytes) !== file.sha256) throw new Error('result file mismatch');
      files.set(file.path, bytes);
    }
    if (attempt === null) {
      // Canonical receipt is controller-authored in reservation order. It binds
      // the aggregate to ALL attempts, not just a successful worker's output.
      const expected = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage: 'execution',
        experiment_id: work.experiment_id, configuration_hash: work.configuration_hash, members }));
      const receipt = files.get('execution-attempts.json');
      if (!receipt || contentHash(receipt) !== contentHash(expected)) throw new Error('execution aggregate membership mismatch');
    }
    await ports.validate(manifest, files);
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= before.state.deadline || before.state.cancelled) throw new Error('completion expired/cancelled');
    const canonical = JSON.stringify({ artifact, attempt, ...(attempt === null ? { members } : {}),
      inputDigest: attempt === null ? contentHash(Buffer.from(JSON.stringify(members))) : members[0].inputDigest,
      validatorHash: ports.validatorHash });
    await this.write([ ...this.dependencyGuards(work), ...memberGuards,
      { ConditionCheck: { TableName: this.table, Key: { pk: `ADMISSION#${work.experiment_id}`, sk: 'STATE' },
        ConditionExpression: '#kind = :kind AND registration_hash = :hash', ExpressionAttributeNames: { '#kind': 'kind' },
        ExpressionAttributeValues: { ':kind': 'SCIENTIFIC_CAMPAIGN_V2', ':hash': contentHash(Buffer.from(JSON.stringify(before.registration))) } } },
      { ConditionCheck: { TableName: this.table, Key: key(work.experiment_id),
        ConditionExpression: '#v = :v AND revision = :revision AND digest = :digest', ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': version, ':revision': before.revision, ':digest': before.digest } } },
      { Put: { TableName: this.table, Item: { ...resultKey(work.experiment_id, stage), version: resultVersion,
        canonical, digest: contentHash(Buffer.from(canonical)), artifact_canonical: JSON.stringify(artifact) },
        ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  }
}
