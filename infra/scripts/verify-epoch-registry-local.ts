import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { EpochPlanRegistry } from '../lib/epoch-plan-registry.js';
import { EpochWorkPlan, epochWorkPlanHash, serializeEpochWorkPlan, executionProfileHash } from '../lib/epoch-work-plan.js';
import { DurableAdmission, Admission } from '../lib/durable-execution.js';
import { EpochEnvelopeInput } from '../lib/epoch-work-binding.js';
import { EpochDecisionStore } from '../lib/epoch-decision-store.js';
import { ControllerDecision } from '../lib/epoch-decision-bridge.js';
import { EpochDrain } from '../lib/epoch-drain.js';
import { EpochTransition } from '../lib/epoch-transition.js';
import { EpochReservation } from '../lib/epoch-reservation.js';
import { verifyEpochScientificLocal } from './verify-epoch-scientific-local.js';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { EpochLaunchPreparation } from '../lib/epoch-launch-preparation.js';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { epochDispatchIntent } from '../lib/epoch-dispatch-intent.js';
import { epochRunTaskRequest } from '../lib/epoch-run-task-request.js';
import { sendEpochTask } from '../lib/epoch-sender.js';
import { epochWatchdogTick } from '../lib/epoch-watchdog.js';
import { reconcileEpochAttachment } from '../lib/epoch-task-attachment.js';
import { ECSClient } from '@aws-sdk/client-ecs';

async function main() {
  const [endpoint, mode] = process.argv.slice(2);
  assert.equal(process.argv.length, 4); assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  assert.ok(['create', 'resume', 'drain-resume', 'transition-resume', 'reservation-resume', 'scientific', 'result-resume', 'watchdog-resume'].includes(mode));
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' },
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
  const table = 'adaptive-rho-dev-control-metadata';
  const doc = DynamoDBDocumentClient.from(raw);
  const clock = () => Math.floor(Date.now() / 1000);
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  try {
    for (let n = 0; ; n++) {
      try { await raw.send(new ListTablesCommand({ Limit: 1 })); break; }
      catch (error) { if (n === 30) throw error; await delay(250); }
    }
    const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8')) as EpochWorkPlan;
    const { decision } = JSON.parse(readFileSync(resolve(__dirname, '../../schemas/examples/v14b/controller-scale-down.expected.json'), 'utf8'));
    // Adapt the local fixture to a real selected policy; do not alter parity examples.
    const policyBytes = readFileSync(resolve(__dirname, '../../artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
    fixture.configuration_hash = JSON.parse(policyBytes.toString()).configuration_hash;
    fixture.execution_profile_hash = executionProfileHash(fixture);
    decision.SourceConfigurationHash = decision.TargetConfigurationHash = fixture.configuration_hash;
    decision.SourceExecutionProfileHash = fixture.execution_profile_hash;
    decision.TargetExecutionProfileHash = executionProfileHash({ ...fixture, epoch_id: decision.TargetEpochId,
      experiment_id: `${fixture.experiment_id}-${decision.TargetEpochId}`, desired_workers: 1, task_allocation: 1 });
    const noop = (sequence: number, reason: string): ControllerDecision => ({ ...decision, Sequence: sequence,
      TargetEpochId: fixture.epoch_id, TargetConfigurationHash: fixture.configuration_hash,
      TargetExecutionProfileHash: fixture.execution_profile_hash, RequiresNewEpoch: false, StopRequested: false,
      Commands: [{ Kind: 0, Value: '', ReasonCode: reason }], ReasonCode: reason });
    const store = new EpochDecisionStore(doc, table);
    if (mode === 'watchdog-resume') {
      const slot = await new EpochReservation(doc, table).inspect(fixture.campaign_id, 0);
      const results = new EpochResultStore(doc, table), root = fixture.experiment_id;
      const e = await results.inspectionExpectation(root, slot.token), plan = JSON.parse(e.canonicalPlan);
      const dispatch = await results.inspectDispatch(root, slot.token), request = JSON.parse(dispatch.canonical);
      const before = (await get(`ADMISSION#${root}`, 'STATE'))!;
      const month = await get(`MONTH#${before.admission.month}`, 'EXECUTION_RESERVATIONS');
      const cluster = before.admission.clusterArn, taskArn = cluster.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32);
      const tags = { ExperimentId: root, ConfigurationHash: before.admission.work.configurationHash,
        EnvelopeHash: before.envelope_hash, LaunchToken: slot.token, EpochId: plan.epoch_id,
        EpochExperimentId: plan.experiment_id, EpochConfigurationHash: plan.configuration_hash,
        WirePlanHash: e.wireHash, DispatchHash: dispatch.sha256 };
      // Explicit ECS response double, real DynamoDB attachment/release transactions.
      const ecs = { async send(command: any) {
        if (command.constructor.name === 'ListTasksCommand') return { taskArns: [taskArn] };
        assert.equal(command.constructor.name, 'DescribeTasksCommand');
        return { tasks: [{ taskArn, clusterArn: cluster, startedBy: slot.token,
          taskDefinitionArn: request.task_definition, lastStatus: 'STOPPED',
          tags: Object.entries(tags).map(([key, value]) => ({ key, value })) }] };
      } } as unknown as ECSClient;
      let attachmentCommits = 0;
      const lostAttachment = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.Key?.sk === 'LAUNCH#' + slot.token && command.input.UpdateExpression) {
          attachmentCommits++; throw new Error('lost attachment reply');
        }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(reconcileEpochAttachment(ecs, new DurableAdmission(lostAttachment), results, root, slot.token, clock()), /lost attachment/);
      assert.equal(attachmentCommits, 1);
      assert.equal((await reconcileEpochAttachment(ecs, new DurableAdmission(lostAttachment), results, root, slot.token, clock())).taskArn, taskArn);
      assert.equal(attachmentCommits, 1);
      assert.deepEqual((await get('ADMISSION#' + root, 'STATE'))!, before);
      let releaseCommits = 0, heartbeats = 0;
      const lost = { async send(command: any) {
        if (command.input.Key?.pk === 'WATCHDOG' && command.input.UpdateExpression) heartbeats++;
        const response = await doc.send(command);
        if (command.input.TransactItems) { releaseCommits++; throw new Error('lost STOPPED release reply'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(epochWatchdogTick(ecs, new DurableAdmission(lost), results, cluster, clock()), /watchdog failures: 1/);
      assert.equal(releaseCommits, 1);
      assert.equal(heartbeats, 0);
      assert.deepEqual(await epochWatchdogTick(ecs, new DurableAdmission(lost), results, cluster, clock()),
        { inspected: 1, stopRequested: [] });
      assert.equal(releaseCommits, 1); assert.equal(heartbeats, 1);
      const after = (await get(`ADMISSION#${root}`, 'STATE'))!;
      const starts = after.starts;
      assert.deepEqual(after, { ...before, active: 0 });
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))!.active, 0);
      assert.deepEqual(await get(`MONTH#${before.admission.month}`, 'EXECUTION_RESERVATIONS'), month);
      console.log(JSON.stringify({ mode, passed: true, originalRootReleasedOnce: true, starts,
        attachmentLostReplyRecovered: true, clusterInventoryVerified: true, healthyOnlyAfterRecovery: true, ecsSdkDouble: true, cloudCalls: false })); return;
    }
    if (mode === 'result-resume') {
      const slot = await new EpochReservation(doc, table).inspect(fixture.campaign_id, 0);
      const pinned = await new EpochResultStore(doc, table).inspectionExpectation(fixture.experiment_id, slot.token);
      assert.equal(pinned.wireHash, slot.wire_plan_hash);
      const dispatch = await new EpochResultStore(doc, table).inspectDispatch(fixture.experiment_id, slot.token);
      assert.equal(JSON.parse(dispatch.canonical).launch_token, slot.token);
      const sendClaim = (await get('ADMISSION#' + fixture.experiment_id, 'SEND_CLAIM#' + slot.token))!;
      assert.equal(sendClaim.version, '14B.send-claim.1');
      assert.equal(sendClaim.dispatch_hash, dispatch.sha256);
      assert.equal(contentHash(Buffer.from(sendClaim.sdk_request)), sendClaim.sdk_request_hash);
      for (const count of [1, 2]) for (let partition = 0; partition < count; partition++) {
        await new EpochResultStore(doc, table).inspectInput(`local-scientific-${count}`,
          `11111111-1111-4111-8111-${String(partition).padStart(12, '0')}`);
        const record = await new EpochResultStore(doc, table).inspect(`local-scientific-${count}`,
          `11111111-1111-4111-8111-${String(partition).padStart(12, '0')}`);
        assert.equal(record.verified.discreteLog, '203'); assert.equal(record.verified.knownAnswerMatched, true);
      }
      console.log(JSON.stringify({ mode, passed: true, acceptedResultsRecoveredAfterRestart: 3, cloudCalls: false })); return;
    }
    if (mode === 'scientific') { await verifyEpochScientificLocal(raw, endpoint); return; }
    if (mode === 'reservation-resume') {
      const reserved = await new EpochReservation(doc, table).inspect(fixture.campaign_id, 0);
      assert.equal(reserved.epoch_id, decision.TargetEpochId); assert.equal(reserved.status, 'RESERVED');
      assert.equal((await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!.starts, 1);
      const { target } = await new EpochTransition(doc, table).inspect(fixture.campaign_id);
      const context = readFileSync(resolve(__dirname, '../../artifacts/generated/step06-smoke/contexts/000000.json'));
      const input = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: target.experiment_id,
        configuration_hash: target.configuration_hash, code_revision: 'a'.repeat(40),
        context: { base64: context.toString('base64'), sha256: contentHash(context) },
        policy: { base64: policyBytes.toString('base64'), sha256: contentHash(policyBytes) },
        settings: { walk_count: 64, distinguished_bits: target.distinguished_bits, max_segment_steps: 256 } }));
      const runtime = { codeRevision: 'a'.repeat(40), workerDllSha256: contentHash(readFileSync(resolve(__dirname,
        '../../src/AdaptiveRho.Worker/bin/Release/net8.0/AdaptiveRho.Worker.dll'))) };
      const before = await get(`ADMISSION#${fixture.experiment_id}`, 'STATE');
      let commits = 0;
      const lostPreparation = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems) { commits++; throw new Error('lost preparation reply'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const preparations = await Promise.allSettled(Array.from({ length: 8 }, () =>
        new EpochLaunchPreparation(lostPreparation, table).prepare(fixture.campaign_id, 0, reserved.token, input, runtime, clock())));
      assert.ok(preparations.every(r => r.status === 'rejected')); assert.equal(commits, 1);
      const pinned = await new EpochResultStore(doc, table).inspectionExpectation(fixture.experiment_id, reserved.token);
      assert.equal(pinned.inputSha256, contentHash(input)); assert.equal(pinned.wireHash, reserved.wire_plan_hash);
      assert.deepEqual(await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'), before);
      const resultStore = new EpochResultStore(doc, table);
      // Synthetic storage reference here; the scientific phase separately tests transport.
      const inputRef = { key: `${workKey({ experimentId: target.experiment_id, configurationHash: target.configuration_hash, taskClass: 'execution' })}/objects/${contentHash(input).slice(7)}`,
        versionId: 'synthetic-dispatch-input', sha256: contentHash(input), bytes: input.length };
      await resultStore.pinInput(fixture.experiment_id, reserved.token, input, inputRef, clock());
      await new DurableAdmission(doc).recordHeartbeat(clock());
      const intent = epochDispatchIntent(pinned, inputRef, before!.admission, reserved as any,
        { taskDefinitionArn: `arn:aws:ecs:us-east-1:${before!.admission.clusterArn.split(':')[4]}:task-definition/adaptive-rho-dev-worker:1`,
          subnetIds: ['subnet-a'], securityGroupId: 'sg-a' }, clock());
      let intentCommits = 0;
      const lostIntent = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems) { intentCommits++; throw new Error('lost dispatch intent response'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(new EpochResultStore(lostIntent, table).pinDispatch(fixture.experiment_id, reserved.token, intent, clock()), /lost dispatch/);
      assert.equal(intentCommits, 1);
      assert.equal(await resultStore.pinDispatch(fixture.experiment_id, reserved.token, intent, clock()), contentHash(Buffer.from(intent)));
      await assert.rejects(resultStore.pinDispatch(fixture.experiment_id, reserved.token,
        JSON.stringify({ ...JSON.parse(intent), task_definition: 'changed' }), clock()), /changed/);
      const sdkRequest = JSON.stringify(epochRunTaskRequest(intent, pinned, inputRef, before!.admission, reserved as any,
        { taskDefinitionArn: JSON.parse(intent).task_definition, subnetIds: ['subnet-a'], securityGroupId: 'sg-a' }, clock()));
      const definitionHash = 'sha256:' + 'f'.repeat(64); // Explicit synthetic reviewed-definition hash; no ECS call.
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `ADMISSION#${fixture.experiment_id}`, sk: 'STATE' },
        UpdateExpression: 'SET cancelled = :v', ExpressionAttributeValues: { ':v': true } }));
      await assert.rejects(resultStore.pinDispatch(fixture.experiment_id, reserved.token, intent, clock()),
        (e: any) => e.name === 'TransactionCanceledException');
      await assert.rejects(resultStore.claimDispatch(fixture.experiment_id, reserved.token, intent, sdkRequest, definitionHash, clock()),
        (e: any) => e.name === 'TransactionCanceledException');
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `ADMISSION#${fixture.experiment_id}`, sk: 'STATE' },
        UpdateExpression: 'SET cancelled = :v', ExpressionAttributeValues: { ':v': false } }));
      assert.deepEqual(await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'), before);
      let sendCommits = 0;
      const definition = { taskDefinitionArn: JSON.parse(intent).task_definition, status: 'ACTIVE', cpu: '1024', memory: '2048',
        networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'],
        taskRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-worker',
        executionRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-image',
        runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
        containerDefinitions: [{ name: 'worker', essential: true, readonlyRootFilesystem: true, user: '65532:65532',
          image: 'example.invalid/image@' + pinned.imageDigest, entryPoint: ['node', '/app/worker.cjs'], command: ['--epoch-v1'] }] };
      // ECS double: no actual RunTask is allowed in this lost-claim scenario.
      let runCalls = 0;
      const senderEcs = { config: { maxAttempts: async () => 1 }, async send(command: any) {
        if (command.constructor.name === 'RunTaskCommand') runCalls++;
        assert.equal(command.constructor.name, 'DescribeTaskDefinitionCommand');
        return { taskDefinition: definition };
      } } as unknown as ECSClient;
      const lostSend = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems) { sendCommits++; throw new Error('lost send claim reply'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const senderConfig = { taskDefinitionArn: JSON.parse(intent).task_definition, subnetIds: ['subnet-a'], securityGroupId: 'sg-a' };
      const reviewedHash = contentHash(Buffer.from(JSON.stringify(definition)));
      // Earlier registry-only fixture intentionally had no control-plane metadata.
      await assert.rejects(sendEpochTask(senderEcs, new DurableAdmission(doc), new EpochResultStore(lostSend, table),
        fixture.experiment_id, reserved.token, senderConfig, reviewedHash, clock), /no longer permitted/);
      assert.equal(sendCommits, 0); assert.equal(runCalls, 0);
      await doc.send(new PutCommand({ TableName: table,
        Item: { pk: 'EXPERIMENT#' + fixture.experiment_id, sk: 'METADATA', status: 'EXECUTION_QUEUED',
          configuration_hash: before!.admission.work.configurationHash },
        ConditionExpression: 'attribute_not_exists(pk)' }));
      const sendRaces = await Promise.allSettled(Array.from({ length: 8 }, () =>
        sendEpochTask(senderEcs, new DurableAdmission(doc), new EpochResultStore(lostSend, table),
          fixture.experiment_id, reserved.token,
          { taskDefinitionArn: JSON.parse(intent).task_definition, subnetIds: ['subnet-a'], securityGroupId: 'sg-a' },
          contentHash(Buffer.from(JSON.stringify(definition))), clock)));
      assert.ok(sendRaces.every(r => r.status === 'rejected')); assert.equal(sendCommits, 1);
      assert.equal(runCalls, 0);
      await assert.rejects(resultStore.claimDispatch(fixture.experiment_id, reserved.token, intent, sdkRequest, definitionHash, clock()),
        (e: any) => e.name === 'TransactionCanceledException');
      assert.deepEqual(await get('ADMISSION#' + fixture.experiment_id, 'STATE'), before);
      await new DurableAdmission(doc).recordHeartbeat(clock());
      await assert.rejects(new EpochReservation(doc, table).reserve(fixture.campaign_id, 0, reserved.token, clock()),
        (e: any) => e.name === 'TransactionCanceledException');
      assert.equal((await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!.starts, 1);
      console.log(JSON.stringify({ mode, passed: true, reservationRecoveredAfterRestart: true, starts: 1, tasksLaunched: false, cloudCalls: false }));
      return;
    }
    if (mode === 'transition-resume') {
      const restored = await new EpochTransition(doc, table).inspect(fixture.campaign_id);
      assert.equal(restored.target.epoch_id, decision.TargetEpochId);
      assert.equal(restored.totalStartsAtClosure, 0); assert.equal(restored.outcome, 'ABORTED_DRAIN');
      const source = await store.inspect(fixture.campaign_id);
      await assert.rejects(new EpochTransition(doc, table).activateAbortedInitial(fixture.campaign_id, source.revision, source.journalHash, clock()),
        (e: any) => e.name === 'TransactionCanceledException');
      assert.deepEqual(await new EpochTransition(doc, table).inspect(fixture.campaign_id), restored);
      assert.equal(await get(`ADMISSION#${restored.target.experiment_id}`, 'STATE'), undefined);
      const rootBefore = (await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!;
      const monthBefore = await get(`MONTH#${rootBefore.admission.month}`, 'EXECUTION_RESERVATIONS');
      await new DurableAdmission(doc).recordHeartbeat(clock());
      let committed = 0;
      const loseResponse = { async send(command: any) {
        const value = await doc.send(command);
        if (command.input.TransactItems) { committed++; throw new Error('reservation response lost'); }
        return value;
      } } as unknown as DynamoDBDocumentClient;
      const races = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
        new EpochReservation(loseResponse, table).reserve(fixture.campaign_id, 0,
          `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`, clock())));
      assert.equal(committed, 1); assert.ok(races.every(r => r.status === 'rejected'));
      const reserved = await new EpochReservation(doc, table).inspect(fixture.campaign_id, 0);
      assert.equal(reserved.experiment_id, restored.target.experiment_id);
      await assert.rejects(new EpochReservation(doc, table).reserve(fixture.campaign_id, 1,
        '44444444-4444-4444-8444-444444444444', clock()), (e: any) => e.name === 'TransactionCanceledException');
      const rootAfter = (await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!;
      assert.deepEqual(rootAfter, { ...rootBefore, starts: 1, active: 1 });
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))!.active, 1);
      assert.deepEqual(await get(`MONTH#${rootBefore.admission.month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
      console.log(JSON.stringify({ mode, passed: true, atomicTransitionSurvivesRestart: true, duplicateRejected: true,
        newAdmissionCreated: false, tasksLaunched: false, cloudCalls: false }));
      return;
    }
    if (mode === 'drain-resume') {
      const observed = await new EpochDrain(doc, table).inspect(fixture.campaign_id);
      assert.equal(observed.totalStarts, 0); assert.equal(observed.activationAuthorized, false);
      assert.deepEqual(observed.stoppedSlots, []);
      await assert.rejects(new DurableAdmission(doc).reserve(fixture.experiment_id,
        '22222222-2222-4222-8222-222222222222', clock()), /launch refused/);
      const source = await store.inspect(fixture.campaign_id);
      const rootBefore = (await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!;
      const monthBefore = await get(`MONTH#${rootBefore.admission.month}`, 'EXECUTION_RESERVATIONS');
      let pausedTransition: any;
      const pause = { async send(command: any) {
        if (command.input.TransactItems) { pausedTransition = command; throw new Error('pause transition before commit'); }
        return doc.send(command);
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(new EpochTransition(pause, table).activateAbortedInitial(fixture.campaign_id, source.revision, source.journalHash, clock()), /pause/);
      // Simulate cancellation AFTER inspection; transaction must reject without partial state.
      const cancelled = async (value: boolean) => doc.send(new UpdateCommand({ TableName: table,
        Key: { pk: `ADMISSION#${fixture.experiment_id}`, sk: 'STATE' }, UpdateExpression: 'SET cancelled = :v', ExpressionAttributeValues: { ':v': value } }));
      await cancelled(true);
      await assert.rejects(doc.send(pausedTransition), (e: any) => e.name === 'TransactionCanceledException'
        && e.CancellationReasons?.[1]?.Code === 'ConditionalCheckFailed');
      assert.equal(await get(`EPOCH_CAMPAIGN#${fixture.campaign_id}`, 'INITIAL_TRANSITION'), undefined);
      await cancelled(false);
      const uncertain = { async send(command: any) {
        const result = await doc.send(command);
        if (command.input.TransactItems) throw new Error('transition response lost after commit');
        return result;
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(new EpochTransition(uncertain, table).activateAbortedInitial(fixture.campaign_id, source.revision, source.journalHash, clock()), /response lost/);
      const recovered = await new EpochTransition(doc, table).inspect(fixture.campaign_id);
      assert.equal(recovered.target.epoch_id, decision.TargetEpochId);
      const rootAfter = (await get(`ADMISSION#${fixture.experiment_id}`, 'STATE'))!;
      const { epoch_current, ...unchanged } = rootAfter;
      assert.deepEqual(unchanged, rootBefore);
      assert.deepEqual(await get(`MONTH#${rootBefore.admission.month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
      assert.deepEqual(await store.inspect(fixture.campaign_id), source);
      console.log(JSON.stringify({ mode, passed: true, drainSurvivesRestart: true, oldReservationBlocked: true, cloudCalls: false }));
      return;
    }
    if (mode === 'create') {
      await raw.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
      const now = clock(); const plan = { ...fixture, deadline_unix_seconds: now + 1800 };
      const admission: Admission = {
        work: { experimentId: plan.experiment_id, configurationHash: plan.configuration_hash, taskClass: 'execution' },
        deadline: plan.deadline_unix_seconds, month: new Date(now * 1000).toISOString().slice(0, 7),
        clusterArn: `arn:aws:ecs:us-east-1:${'0'.repeat(12)}:cluster/adaptive-rho-dev-execution`,
        envelope: { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: `sha256:${'b'.repeat(64)}`,
          maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
          vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 },
        rates: { id: 'synthetic-local-rates-not-prices', validUntilEpochSeconds: now + 3600,
          cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 } };
      await new DurableAdmission(doc).register(admission, now);
      let committed = false;
      const lostResponse = { async send(command: any) {
        await doc.send(command); committed = true;
        throw new Error('synthetic response lost after real local transaction commit');
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(new EpochPlanRegistry(lostResponse, table).bindInitial(
        serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), admission, now), /response lost/);
      assert.ok(committed);
      const bound = await new EpochPlanRegistry(doc, table).inspect(plan.campaign_id);
      assert.equal(bound.rootAdmissionId, plan.experiment_id);
      assert.equal((await get(`ADMISSION#${plan.experiment_id}`, 'STATE'))!.starts, 0);
      await store.initialize(plan.campaign_id, now);
      const initial = await store.inspect(plan.campaign_id);
      const racing = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
        store.append(plan.campaign_id, initial.revision, initial.journalHash, noop(1, `racer-${i}`), now)));
      assert.equal(racing.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(racing.filter(r => r.status === 'rejected').length, 7);
      const winner = await store.inspect(plan.campaign_id);
      assert.equal(winner.revision, 1);
      const lostDecisionResponse = { async send(command: any) {
        const result = await doc.send(command);
        if (command.input.TransactItems) throw new Error('decision response lost after commit');
        return result;
      } } as unknown as DynamoDBDocumentClient;
      await assert.rejects(new EpochDecisionStore(lostDecisionResponse, table).append(plan.campaign_id,
        winner.revision, winner.journalHash, noop(2, 'recovery'), now), /response lost/);
      assert.equal((await store.inspect(plan.campaign_id)).revision, 2);
      console.log(JSON.stringify({ mode, passed: true, committedBeforeLostResponse: true, starts: 0, cloudCalls: false }));
      return;
    }
    const registry = new EpochPlanRegistry(doc, table);
    const before = await registry.inspect(fixture.campaign_id);
    const row = (await get(`EPOCH_CAMPAIGN#${fixture.campaign_id}`, 'INITIAL_BINDING'))!;
    const input = row.input as EpochEnvelopeInput;
    const rootBefore = await get(`ADMISSION#${input.work.experimentId}`, 'STATE');
    const month = (rootBefore!.admission as Admission).month;
    const monthBefore = await get(`MONTH#${month}`, 'EXECUTION_RESERVATIONS');
    assert.equal(rootBefore!.starts, 0);
    const restored = await store.inspect(fixture.campaign_id);
    assert.equal(restored.revision, 2);
    assert.equal(restored.replay.state.lastSequence, 2);
    // Reconciliation remains read-only even after expiry; replay cannot append twice.
    await store.append(fixture.campaign_id, restored.revision, restored.journalHash, noop(2, 'recovery'), input.deadline + 1);
    await assert.rejects(store.append(fixture.campaign_id, 1, restored.journalHash, decision, clock()), /stale/);
    await assert.rejects(store.append(fixture.campaign_id, 2, restored.journalHash, decision, input.deadline), /deadline/);
    const cancel = async (value: boolean) => doc.send(new UpdateCommand({ TableName: table,
      Key: { pk: `ADMISSION#${input.work.experimentId}`, sk: 'STATE' }, UpdateExpression: 'SET cancelled = :value',
      ExpressionAttributeValues: { ':value': value } }));
    await cancel(true);
    await assert.rejects(store.append(fixture.campaign_id, 2, restored.journalHash, decision, clock()),
      (e: any) => e.name === 'TransactionCanceledException' && e.CancellationReasons?.[1]?.Code === 'ConditionalCheckFailed');
    assert.equal((await store.inspect(fixture.campaign_id)).revision, 2);
    await cancel(false);
    const accepted = await store.append(fixture.campaign_id, 2, restored.journalHash, decision, clock());
    const pending = await store.inspect(fixture.campaign_id);
    assert.equal(accepted.revision, 3);
    assert.equal(pending.replay.state.pending!.target.desired_workers, 1);
    assert.equal(pending.replay.state.plan.epoch_id, fixture.epoch_id); // not activated
    await assert.rejects(store.initialize(fixture.campaign_id, clock()), (e: any) => e.name === 'TransactionCanceledException');
    assert.deepEqual(await store.inspect(fixture.campaign_id), pending);
    assert.deepEqual(await get(`ADMISSION#${input.work.experimentId}`, 'STATE'), rootBefore);
    assert.deepEqual(await get(`MONTH#${month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
    const races = await Promise.allSettled(Array.from({ length: 8 }, () =>
      new EpochPlanRegistry(doc, table).bindInitial(before.prepared.canonical_plan, before.prepared.wire_plan_hash, input, clock())));
    for (const result of races) { assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert.equal(result.reason.name, 'TransactionCanceledException'); }
    assert.deepEqual(await registry.inspect(fixture.campaign_id), before);
    assert.deepEqual(await get(`ADMISSION#${input.work.experimentId}`, 'STATE'), rootBefore);
    assert.deepEqual(await get(`MONTH#${month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
    // Simulated start accounting only: no ECS task exists or is launched.
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `ADMISSION#${input.work.experimentId}`, sk: 'STATE' },
      UpdateExpression: 'ADD #s :one, #a :one', ExpressionAttributeNames: { '#s': 'starts', '#a': 'active' }, ExpressionAttributeValues: { ':one': 1 } }));
    const candidate = { ...(JSON.parse(before.prepared.canonical_plan) as EpochWorkPlan), campaign_id: 'late-binding' };
    await assert.rejects(registry.bindInitial(serializeEpochWorkPlan(candidate), epochWorkPlanHash(candidate), input, clock()),
      (error: any) => error.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed');
    assert.equal(await get('EPOCH_CAMPAIGN#late-binding', 'INITIAL_BINDING'), undefined);
    assert.deepEqual(await get(`MONTH#${month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
    // Undo only this fixture's synthetic counters; there are no tasks or reservations.
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `ADMISSION#${input.work.experimentId}`, sk: 'STATE' },
      UpdateExpression: 'SET #s = :zero, #a = :zero', ExpressionAttributeNames: { '#s': 'starts', '#a': 'active' },
      ExpressionAttributeValues: { ':zero': 0 } }));
    const ledger = new DurableAdmission(doc); await ledger.recordHeartbeat(clock());
    let staleReservation: any;
    const pausedReservation = { async send(command: any) {
      if (command.input.TransactItems) { staleReservation = command; throw new Error('paused before reservation commit'); }
      return doc.send(command);
    } } as unknown as DynamoDBDocumentClient;
    await assert.rejects(new DurableAdmission(pausedReservation).reserve(input.work.experimentId,
      '11111111-1111-4111-8111-111111111111', clock()), /paused/);
    assert.ok(staleReservation);
    const lostDrain = { async send(command: any) {
      const result = await doc.send(command);
      if (command.input.TransactItems) throw new Error('drain response lost after commit');
      return result;
    } } as unknown as DynamoDBDocumentClient;
    await assert.rejects(new EpochDrain(lostDrain, table).begin(fixture.campaign_id, pending.revision, pending.journalHash, clock()), /response lost/);
    // A reservation that read the root BEFORE drain still loses at transaction commit.
    await assert.rejects(doc.send(staleReservation), (e: any) => e.name === 'TransactionCanceledException'
      && e.CancellationReasons?.[1]?.Code === 'ConditionalCheckFailed');
    const observed = await new EpochDrain(doc, table).inspect(fixture.campaign_id);
    assert.equal(observed.totalStarts, 0); assert.equal(observed.activationAuthorized, false);
    assert.equal(await get(`ADMISSION#${input.work.experimentId}`, 'LAUNCH#11111111-1111-4111-8111-111111111111'), undefined);
    assert.equal(await get('EXECUTION_GLOBAL', 'CAPACITY'), undefined);
    assert.deepEqual(await get(`MONTH#${month}`, 'EXECUTION_RESERVATIONS'), monthBefore);
    console.log(JSON.stringify({ mode, passed: true, realDynamoDB: true, persistedAcrossRestart: true, rejectedDuplicates: 8,
      unchangedMonthlyReservation: true, lateBindingRejectedAtomically: true, cloudCalls: false,
      decisionCAS: { competingWriters: 8, winners: 1, lostResponseRecoveredAfterRestart: true,
        revision: 3, cancelledWriteRejected: true, deadlineWriteRejected: true, activationEnabled: false },
      drainBarrier: { staleReservationRejectedAtomically: true, lostCommitResponseReconciled: true },
      limitations: 'initial binding only; simulated start counter, no ECS/worker/epoch transition' }));
  } finally { raw.destroy(); }
}
main().catch(error => { console.error(JSON.stringify({ failed: true, error: error.name, message: error.message })); process.exitCode = 1; });
