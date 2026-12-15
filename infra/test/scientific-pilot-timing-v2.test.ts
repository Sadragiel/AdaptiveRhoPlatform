import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { createCampaignV2, estimateCampaignV2, reserveCampaignAttemptV2, type CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { parseLaunchPlanV2, type LaunchPlanV2 } from '../lib/scientific-launch-plan-v2.js';
import { assertScientificPilotTimingMatchV2, requireScientificPilotTimingV2, scientificPilotDispatchDeadlineV2, scientificPilotWorkerTimeoutV2,
  type ScientificPilotTimingBindingV2 } from '../lib/scientific-pilot-timing-v2.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { runBoundedPilotShard, runBoundedProcess } from '../lib/scientific-worker.js';
import { pilotExecutionHandler } from '../lib/pilot-execution-handler.js';
import { withScientificWorkerMonitorV2 } from '../lib/scientific-worker-monitor-v2.js';
import { bindObserverTimingV2, readObserverTimingV2 } from '../lib/scientific-observer-timing-v2.js';
import { checkFinalizerWorkerWindowV2, type FinalizerProfileV2 } from '../lib/scientific-finalizer-profile-v2.js';

const hash = (x: string) => contentHash(Buffer.from(x));
const campaign = 'v2-pilot-adaptive-study-20261204', configurationHash = hash('pilot');
const binding: ScientificPilotTimingBindingV2 = { version: '14B.pilot-timing.2', timing: {
  campaign, configurationHash, unitsPerShard: 44, unitSeconds: 120, workerSeconds: 6000,
  workerPreparationAndPublicationSeconds: 720, executionCollectionWaitSeconds: 140,
  executionLaunchWorkflowSeconds: 6600, executionWaitSeconds: 110, executionObserverSeconds: 6800,
  executionParentSeconds: 7000, parentSeconds: 11800,
}};
const rate = { id: 'local fixture only', validUntilEpochSeconds: 30000,
  cpuMicroUsdPerSecond: 12, memoryMicroUsdPerGiBSecond: 2, ipv4MicroUsdPerSecond: 2 };
const fixtureEnvelope = (): CampaignEnvelopeV2 => ({
  version: '14B.campaign.2', region: 'us-east-1', environment: 'dev', maxTaskStarts: 8,
  maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2, stopGraceSeconds: 30,
  overheadMicroUsd: 30000, maximumMicroUsd: 999440,
  stages: Object.fromEntries(scientificStagesV2.map(s => [s, {
    imageDigest: hash(s), taskDeadlineSeconds: s === 'execution' ? 6000 : 420,
  }])) as CampaignEnvelopeV2['stages'],
  pilotTiming: structuredClone(binding),
});
const fixturePlan = (): LaunchPlanV2 => ({
  version: '14B.launch-plan.1', account: '000000000000', campaignId: campaign, configurationHash,
  network: { subnet: 'subnet-00000000', securityGroup: 'sg-00000000', capacityProvider: 'FARGATE' },
  stages: Object.fromEntries(scientificStagesV2.map(s => [s, {
    taskDefinition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-scientific-' + s + ':1',
    imageDigest: hash(s), codeRevision: 'a'.repeat(40), workerSeconds: s === 'execution' ? 6000 : 420,
    settings: Array.from({ length: s === 'execution' ? 2 : 1 }, (_, i) => {
      const sha256 = hash(s + i);
      return { key: scientificWorkKeyV2(campaign, configurationHash, s) + '/settings/' + sha256.slice(7),
        sha256, version_id: 'fixture-version', bytes: 123 };
    }),
  }])) as LaunchPlanV2['stages'],
  pilotTiming: structuredClone(binding),
});
const bytes = (x: unknown) => Buffer.from(JSON.stringify(x));

test('pilot reservation covers the three-long and five-short worst case without changing legacy identity', () => {
  const envelope = fixtureEnvelope();
  const estimate = estimateCampaignV2(envelope, rate, 1);
  assert.equal(estimate.maximumBillableSecondsPerAttempt, 6090);
  assert.equal(estimate.reservedMicroUsd, (3 * 6090 + 5 * 510) * 18 + 30000);
  const exact = createCampaignV2(campaign, envelope, rate, 1, 11801);
  assert.equal(reserveCampaignAttemptV2(exact, envelope, rate, 5711, 'execution-0', 'execution').created, true);
  assert.throws(() => reserveCampaignAttemptV2(exact, envelope, rate, 5712, 'execution-0', 'execution'), /deadline/);
  assert.throws(() => createCampaignV2(campaign, envelope, rate, 1, 11800), /contain/);
  assert.throws(() => createCampaignV2(campaign + '-other', envelope, rate, 1, 11801), /foreign/);
  assert.throws(() => estimateCampaignV2({ ...envelope, maximumMicroUsd: estimate.reservedMicroUsd - 1 }, rate, 1), /cap/);
  delete envelope.pilotTiming;
  assert.throws(() => estimateCampaignV2(envelope, rate, 1), /integer/);
  envelope.stages.execution.taskDeadlineSeconds = 420;
  const legacy = estimateEnvelope({
    version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: envelope.stages.generation.imageDigest,
    maxTaskStarts: 8, maxConcurrentTasks: 2, taskDeadlineSeconds: 420, stopGraceSeconds: 30,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: envelope.overheadMicroUsd, maximumMicroUsd: envelope.maximumMicroUsd,
  }, rate, 1);
  assert.equal(estimateCampaignV2(envelope, rate, 1).envelopeHash, contentHash(bytes([
    '14B.campaign.2', legacy.envelopeHash, 3, scientificStagesV2.map(s => [s, hash(s), 420]),
  ])));
});

test('pinned launch plan and funded envelope must carry the same reviewed scope and window', () => {
  const plan = fixturePlan();
  assert.deepEqual(parseLaunchPlanV2(bytes(plan)), plan);
  assert.doesNotThrow(() => assertScientificPilotTimingMatchV2(plan.pilotTiming, binding, campaign, configurationHash));
  const reordered = { ...binding, timing: Object.fromEntries(Object.entries(binding.timing).reverse()) as typeof binding.timing };
  assert.doesNotThrow(() => assertScientificPilotTimingMatchV2(reordered, binding, campaign, configurationHash));
  assert.throws(() => assertScientificPilotTimingMatchV2(plan.pilotTiming, undefined, campaign, configurationHash), /funded/);
  assert.throws(() => assertScientificPilotTimingMatchV2(plan.pilotTiming, binding, campaign, hash('foreign')), /foreign/);
  const drift = structuredClone(binding); drift.timing.parentSeconds += 1;
  assert.throws(() => assertScientificPilotTimingMatchV2(plan.pilotTiming, drift, campaign, configurationHash), /funded/);
  assert.throws(() => requireScientificPilotTimingV2({ ...binding, extra: true } as ScientificPilotTimingBindingV2), /fields/);
  const extra = { ...binding, timing: { ...binding.timing, tag: 'unexpected' } };
  assert.throws(() => requireScientificPilotTimingV2(extra), /fields/);
  const invalid = fixturePlan(); invalid.stages.execution.workerSeconds -= 1;
  assert.throws(() => parseLaunchPlanV2(bytes(invalid)), /launch stage/);
  delete invalid.pilotTiming;
  assert.throws(() => parseLaunchPlanV2(bytes(invalid)), /launch stage/);
  invalid.stages.execution.workerSeconds = 420;
  assert.doesNotThrow(() => parseLaunchPlanV2(bytes(invalid)));
});

test('the long process limit applies only to bound execution shards', async () => {
  const cwd = tmpdir(), why = new Error('expected abort without spawn');
  const aborted = AbortSignal.abort(why);
  const spec = { executable: process.execPath, cwd, timeoutMilliseconds: 6000000, signal: aborted,
    args: [join(cwd, 'solver.dll'), 'run-pilot-shard', join(cwd, 'plan.json'), '--workspace', cwd, '--shard', '0'] };
  const runtime = { python: process.execPath, pythonSource: cwd, dotnet: process.execPath,
    generatorDll: spec.args[0], generatorDllSha256: hash('fixture'), timeoutMilliseconds: spec.timeoutMilliseconds };
  assert.throws(() => pilotExecutionHandler(runtime, 0));
  assert.doesNotThrow(() => pilotExecutionHandler(runtime, 0, binding));
  assert.equal(scientificPilotWorkerTimeoutV2(undefined, campaign, configurationHash, 'execution'), 600);
  assert.equal(scientificPilotWorkerTimeoutV2(binding, campaign, configurationHash, 'training'), 600);
  assert.equal(scientificPilotWorkerTimeoutV2(binding, campaign, configurationHash, 'execution'), 6000);
  assert.throws(() => scientificPilotWorkerTimeoutV2(binding, campaign, hash('foreign'), 'execution'), /foreign/);
  await assert.rejects(runBoundedProcess(spec), /bounds/);
  await assert.rejects(runBoundedPilotShard(spec, binding, campaign), error => error === why);
  await assert.rejects(runBoundedPilotShard({ ...spec, args: [...spec.args.slice(0, -1), '2'] }, binding, campaign), /shard command/);
  await assert.rejects(runBoundedPilotShard({ ...spec, timeoutMilliseconds: 6000001 }, binding, campaign), /bounds/);
});

test('worker monitor admits the trusted long shard and checks its one-shot claim', async () => {
  const arn = 'synthetic-task';
  const envelope = fixtureEnvelope();
  const fixture = { registration: { campaignId: campaign, configurationHash, envelope },
    state: { deadline: 11801, cancelled: false, attempts: [{ id: 'execution-0', stage: 'execution', taskArn: arn, stopped: false }] },
    revision: 1, digest: 'fixture', canonical: 'fixture' };
  let claims = 0;
  const store = { inspect: async () => structuredClone(fixture),
    inspectWorkerClaim: async () => { claims++; return { digest: 'fixture' }; } } as unknown as
    Parameters<typeof withScientificWorkerMonitorV2>[0];
  const body = executionBody();
  const run = (deadline: number) => withScientificWorkerMonitorV2(store, body, 'execution', 'execution-0', arn,
    deadline, new AbortController().signal, async () => 'executed', () => 1);
  assert.equal(await run(6001), 'executed');
  assert.equal(claims, 2);
  await assert.rejects(run(6002), /deadline/);
  delete envelope.pilotTiming;
  await assert.rejects(run(6001), /deadline/);
  assert.equal(claims, 2);
});

function executionBody() {
  const ancestors = scientificStagesV2.slice(0, 4);
  return JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: campaign,
    configuration_hash: configurationHash, task_token: 'synthetic-token', dependencies: ancestors.map(stage => ({
      stage, experiment_id: campaign, configuration_hash: configurationHash, sha256: hash(stage),
      key: scientificWorkKeyV2(campaign, configurationHash, stage) + '/manifest.json', version_id: 'fixture',
    })) });
}

test('late second launch has its own bounded shard deadline and preserves collection margin', () => {
  const dispatch = (slot: number, now: number, parentDeadline = 7100) =>
    scientificPilotDispatchDeadlineV2(binding, campaign, configurationHash, slot, 100, now, parentDeadline);
  assert.equal(dispatch(0, 195), 6195);
  assert.equal(dispatch(1, 260), 6260);
  assert.equal(dispatch(1, 260) + 90, 100 + requireScientificPilotTimingV2(binding).latestStoppedSeconds);
  assert.throws(() => dispatch(0, 196), /window/);
  assert.throws(() => dispatch(1, 261), /window/);
  assert.throws(() => dispatch(1, 260, 7101), /window/);
  assert.throws(() => dispatch(2, 260), /window/);
});

test('observer derives the pilot deadlines from immutable registration and never extends redelivery', async () => {
  const fixture = { registration: { campaignId: campaign, configurationHash, envelope: fixtureEnvelope() },
    state: { deadline: 12000, cancelled: false, attempts: [] }, revision: 1, digest: hash('fixture') };
  type Db = Parameters<typeof bindObserverTimingV2>[0];
  const rows = new Map<string, any>();
  const db = { config: { region: async () => 'us-east-1', maxAttempts: async () => 1 },
    send: async ({ input }: { input: any }) => {
      const item = input.TransactItems?.[2]?.Put.Item;
      if (!item) return { Item: rows.get(input.Key.sk) };
      if (rows.has(item.sk)) throw Error('immutable timing slot');
      rows.set(item.sk, item);
      return {};
    } } as unknown as Db;
  const store = { inspect: async () => structuredClone(fixture),
    inspectWorkflow: async () => {} } as unknown as Parameters<typeof bindObserverTimingV2>[1];
  const arn = 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:pilot-fixture';
  const signal = new AbortController().signal, body = executionBody();
  const bind = (entered: number) => bindObserverTimingV2(db, store, body, 'execution', arn, entered, signal, () => entered);
  const read = (at: number) => readObserverTimingV2(db, store, body, 'execution', arn, signal, () => at);
  assert.equal((await bind(100)).parentDeadline, 7100);
  assert.equal((await read(6790)).parentDeadline, 7100);
  await assert.rejects(bind(101), /immutable/);
  await assert.rejects(read(7100), /expired/);
  const row = rows.get('OBSERVER_STAGE_TIMING#execution');
  const changed = JSON.parse(row.canonical);
  row.canonical = JSON.stringify({ ...changed, parentDeadline: 7101 });
  row.digest = contentHash(Buffer.from(row.canonical));
  await assert.rejects(read(200), /binding/);
  const generation = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: campaign,
    configuration_hash: configurationHash, dependencies: [], task_token: 'synthetic-token' });
  assert.equal((await bindObserverTimingV2(db, store, generation, 'generation', arn, 200, signal, () => 200)).parentDeadline, 1100);
});

test('pilot finalizer keeps the short worker budget and fits into the post-collection companion', () => {
  const finalizer: FinalizerProfileV2 = { functionArn: 'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',
    memoryMiB: 512, timeoutSeconds: 120, billedInitAllowanceSeconds: 30, maxInvocations: 12,
    workerWindowSeconds: 510, dispatchSlackSeconds: 60, validationAndCommitMarginSeconds: 30 };
  const envelope = fixtureEnvelope();
  assert.equal(checkFinalizerWorkerWindowV2(finalizer, envelope), 510);
  assert.throws(() => checkFinalizerWorkerWindowV2({ ...finalizer, dispatchSlackSeconds: 61 }, envelope), /companion|handoff/);
  assert.throws(() => checkFinalizerWorkerWindowV2({ ...finalizer, workerWindowSeconds: 509 }, envelope), /understates/);
  delete envelope.pilotTiming;
  assert.throws(() => checkFinalizerWorkerWindowV2(finalizer, envelope), /deadline/);
});
