import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { bootstrapEpochWorker } from '../lib/epoch-worker-bootstrap.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { serializeEpochWorkPlan, epochWorkPlanHash, executionProfileHash } from '../lib/epoch-work-plan.js';
import { verifyEpochResult } from '../lib/epoch-result.js';
import { DynamoDBDocumentClient, PutCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { EpochResultStore } from '../lib/epoch-result-store.js';
import { EpochResultPublisher } from '../lib/epoch-result-publisher.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { S3Client } from '@aws-sdk/client-s3';
import { EpochInputArtifacts } from '../lib/epoch-input-artifacts.js';
import { completeEpochWorker, epochWorkerConfiguration } from '../lib/epoch-worker-main.js';
import { inspectEpochCompletion } from '../lib/epoch-completion.js';
import { commitEpochCompletionDecision, inspectEpochCompletionDecision } from '../lib/epoch-completion-decision.js';
import { publishEpochCompletionArtifact, reconcileEpochCompletionArtifact } from '../lib/epoch-completion-artifact.js';
import { sendEpochCompletionCallback } from '../lib/epoch-callback-send.js';
import { reconcileEpochCallback } from '../lib/epoch-callback-reconcile.js';
import { advanceEpochCompletion } from '../lib/epoch-completion-coordinator.js';
import { pollEpochCompletion } from '../lib/epoch-completion-route.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { SFNClient } from '@aws-sdk/client-sfn';

/** Bounded real C# execution against local DB; not an AWS admission/launcher test. */
export async function verifyEpochScientificLocal(raw: DynamoDBClient, endpoint: string,
  options?: { fixtureRoot: string; dll: string; dotnet: string; outputParent: string; completeEntry: boolean }) {
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  await raw.send(new CreateTableCommand({ TableName: 'adaptive-rho-dev-distinguished-points', BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'scope', AttributeType: 'S' }, { AttributeName: 'point', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'scope', KeyType: 'HASH' }, { AttributeName: 'point', KeyType: 'RANGE' }] }));
  const root = options?.fixtureRoot ?? resolve(__dirname, '../..');
  const context = await readFile(join(root, 'artifacts/generated/step06-smoke/contexts/000000.json'));
  const policy = await readFile(join(root, 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const dll = options?.dll ?? join(root, 'src/AdaptiveRho.Worker/bin/Release/net8.0/AdaptiveRho.Worker.dll');
  const dotnet = options?.dotnet ?? (process.env.ProgramFiles ? join(process.env.ProgramFiles, 'dotnet/dotnet.exe') : '/usr/bin/dotnet');
  const revision = 'a'.repeat(40); // Explicit synthetic local revision, not deployed provenance.
  const base = JSON.parse(await readFile(join(root, 'schemas/examples/v14b/epoch-work-plan.example.json'), 'utf8'));
  const parent = options?.outputParent ?? join(root, 'artifacts/step14b'); await mkdir(parent, { recursive: true });
  const output = await mkdtemp(join(parent, 'epoch-scientific-'));
  const summary: any[] = [];
  const doc = DynamoDBDocumentClient.from(raw), table = 'adaptive-rho-dev-control-metadata';
  const results = new EpochResultStore(doc, table);
  // Real transport logic, explicitly in-memory S3 SDK double. No AWS calls.
  const objects = new Map<string, Buffer>();
  const s3 = { async send(command: any) {
    const p = command.input;
    if (command.constructor.name === 'PutObjectCommand') {
      assert.equal(p.IfNoneMatch, '*'); assert.equal(p.ServerSideEncryption, 'AES256');
      if (objects.has(p.Key)) throw Object.assign(new Error('existing local object'), { name: 'PreconditionFailed' });
      objects.set(p.Key, Buffer.from(p.Body)); return { VersionId: 'synthetic-local-artifact-version' };
    }
    assert.ok(p.VersionId === undefined || p.VersionId === 'synthetic-local-artifact-version');
    const bytes = objects.get(p.Key); assert.ok(bytes);
    return { VersionId: 'synthetic-local-artifact-version', Body: (async function* () { yield bytes; })() };
  } } as unknown as S3Client;
  const transport = new ArtifactTransport(s3, 'local-artifact-double');
  const publisher = new EpochResultPublisher(results, transport, () => Math.floor(Date.now() / 1000));
  for (const count of [1, 2] as const) {
    const plan = { ...base, experiment_id: `local-epoch-scientific-${count}`, epoch_id: `epoch-${count}`,
      configuration_hash: JSON.parse(policy.toString()).configuration_hash, logical_partitions: count,
      desired_workers: 1, distinguished_bits: 3, batch_size: 7, restart_limit: 2,
      deadline_unix_seconds: Math.floor(Date.now() / 1000) + 180 };
    plan.execution_profile_hash = executionProfileHash(plan);
    const rootId = `local-scientific-${count}`, imageDigest = `sha256:${'b'.repeat(64)}`;
    // Synthetic admission rows exercise result transaction conditions, not an ECS launcher.
    const rootRow = { pk: `ADMISSION#${rootId}`, sk: 'STATE', cancelled: false, starts: 1, active: 1,
      epoch_current: { campaign: plan.campaign_id, wire_hash: epochWorkPlanHash(plan) },
      admission: { deadline: plan.deadline_unix_seconds, envelope: { imageDigest } } };
    await doc.send(new PutCommand({ TableName: table, Item: rootRow, ConditionExpression: 'attribute_not_exists(pk)' }));
    await doc.send(new PutCommand({ TableName: table, Item: { pk: `EXPERIMENT#${rootId}`, sk: 'METADATA',
      status: 'EXECUTION_QUEUED' }, ConditionExpression: 'attribute_not_exists(pk)' }));
    const input = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: plan.experiment_id,
      configuration_hash: plan.configuration_hash, code_revision: revision,
      context: { base64: context.toString('base64'), sha256: contentHash(context) },
      policy: { base64: policy.toString('base64'), sha256: contentHash(policy) },
      settings: { walk_count: 64, distinguished_bits: 3, max_segment_steps: 256 } }));
    for (let partition = 0; partition < count; partition++) {
      const workspaceRoot = join(output, `count-${count}-partition-${partition}`);
      const launchToken = `11111111-1111-4111-8111-${String(partition).padStart(12, '0')}`;
      await doc.send(new PutCommand({ TableName: table, Item: { pk: rootRow.pk, sk: `LAUNCH#${launchToken}`, version: '14B.epoch-slot.1',
        reserved_at: Math.floor(Date.now() / 1000),
        token: launchToken, wire_plan_hash: epochWorkPlanHash(plan), status: 'RESERVED', partition_index: partition,
        experiment_id: plan.experiment_id, configuration_hash: plan.configuration_hash }, ConditionExpression: 'attribute_not_exists(pk)' }));
      await doc.send(new PutCommand({ TableName: table, Item: { pk: `EPOCH_CAMPAIGN#${plan.campaign_id}`, sk: `PARTITION#${plan.epoch_id}#${partition}`,
        version: '14B.epoch-assignment.1',
        token: launchToken, wire_plan_hash: epochWorkPlanHash(plan), root_admission_id: rootId }, ConditionExpression: 'attribute_not_exists(pk)' }));
      const expectation = { canonicalPlan: serializeEpochWorkPlan(plan), wireHash: epochWorkPlanHash(plan), rootAdmissionId: rootId,
        launchToken, partitionIndex: partition, codeRevision: revision, workerDllSha256: contentHash(await readFile(dll)),
        imageDigest, inputSha256: contentHash(input) };
      await results.prepare(expectation, input, Math.floor(Date.now() / 1000));
      let inputCommits = 0;
      const lostInput = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems) { inputCommits++; throw new Error('lost input pin response'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const inputRaces = await Promise.allSettled(Array.from({ length: 8 }, () =>
        new EpochInputArtifacts(new EpochResultStore(lostInput, table), transport, () => Math.floor(Date.now() / 1000))
          .publish(rootId, launchToken, input)));
      assert.ok(inputRaces.every(r => r.status === 'rejected')); assert.equal(inputCommits, 1,
        JSON.stringify(inputRaces.map(r => r.status === 'rejected' ? { type: r.reason?.name, message: r.reason?.message } : { status: r.status })));
      const pinnedInput = await new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)).load(rootId, launchToken);
      assert.deepEqual(pinnedInput.bytes, input);
      // Synthetic ECS identity/dispatch only: no real task or launcher in this fixture.
      const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
      const taskArn = cluster.replace(':cluster/', ':task/') + '/' + String(count * 10 + partition).padStart(32, '0');
      const intent = JSON.stringify({ schema_version: '14B.dispatch-intent.1', root_admission_id: rootId, launch_token: launchToken,
        task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
        wire_plan_hash: expectation.wireHash, input: pinnedInput.ref, cluster, deadline: Math.floor(Date.now() / 1000) + 60,
        image_digest: imageDigest, code_revision: revision, worker_dll_sha256: expectation.workerDllSha256,
        partition, count: 1, vcpu: 1, memory_gib: 2 });
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: 'WATCHDOG', sk: 'HEALTH' },
        UpdateExpression: 'SET last_success = :now', ExpressionAttributeValues: { ':now': Math.floor(Date.now() / 1000) } }));
      await results.pinDispatch(rootId, launchToken, intent, Math.floor(Date.now() / 1000));
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: `LAUNCH#${launchToken}` },
        UpdateExpression: 'SET task_arn = :arn', ExpressionAttributeValues: { ':arn': taskArn } }));
      const metadataUri = 'http://169.254.170.2/v4/synthetic-container';
      const container = { Name: 'worker', DockerId: 'synthetic-container', Type: 'NORMAL', ImageID: imageDigest,
        KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
      const readMetadata = async (url: string) => url === metadataUri ? container : {
        Cluster: cluster, TaskARN: taskArn, Family: 'adaptive-rho-dev-worker', Revision: '1', LaunchType: 'FARGATE',
        KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] };
      const loseEntryReply = options?.completeEntry && count === 2 && partition === 1;
      let entryCommits = 0;
      const entryDoc = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems?.some((item: any) => item.Put?.Item?.sk?.startsWith('VERIFIED_RESULT#'))) {
          entryCommits++; throw new Error('lost entry publication reply');
        }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const entryPublisher = loseEntryReply ? new EpochResultPublisher(new EpochResultStore(entryDoc, table),
        transport, () => Math.floor(Date.now() / 1000)) : publisher;
      const runBootstrap = () => bootstrapEpochWorker(results, new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)),
        rootId, launchToken, { dotnetPath: dotnet, workerDll: dll, workerDllSha256: expectation.workerDllSha256,
          codeRevision: revision, workspaceRoot, timeoutSeconds: 30, imageDigest, endpoint }, metadataUri,
          new AbortController().signal, () => Math.floor(Date.now() / 1000), readMetadata);
      const run = async () => {
        if (!options?.completeEntry) return runBootstrap();
        const now = () => Math.floor(Date.now() / 1000);
        const config = epochWorkerConfiguration({ ADAPTIVE_RHO_ROOT_ADMISSION_ID: rootId, ADAPTIVE_RHO_LAUNCH_TOKEN: launchToken,
          ADAPTIVE_RHO_DISPATCH_HASH: contentHash(Buffer.from(intent)), ADAPTIVE_RHO_IMAGE_DIGEST: imageDigest,
          ADAPTIVE_RHO_DEADLINE: String(JSON.parse(intent).deadline), ARTIFACT_BUCKET: 'adaptive-rho-dev-artifacts-000000000000-us-east-1',
          ECS_CONTAINER_METADATA_URI_V4: metadataUri }, { epoch_worker_version: '14B.epoch-worker.1',
          code_revision: revision, worker_dll_sha256: expectation.workerDllSha256 }, now());
        const accepted = await completeEpochWorker(config, { dotnetPath: dotnet, workerDll: dll,
          workerDllSha256: expectation.workerDllSha256, codeRevision: revision, workspaceRoot,
          timeoutSeconds: 30, imageDigest, endpoint }, results, new EpochInputArtifacts(results, transport, now),
          entryPublisher, new AbortController().signal, now,
          (s, i, r, t, rt, m, signal, clock) => bootstrapEpochWorker(s, i, r, t, rt, m, signal, clock, readMetadata));
        return transport.get({ experimentId: plan.experiment_id, configurationHash: plan.configuration_hash, taskClass: 'execution' }, accepted.artifact);
      };
      const workerRaces = await Promise.allSettled(Array.from({ length: 8 }, run));
      const winners = workerRaces.filter((r): r is PromiseFulfilledResult<Uint8Array> => r.status === 'fulfilled');
      assert.equal(winners.length, loseEntryReply ? 0 : 1, JSON.stringify(workerRaces.map(r => r.status === 'rejected'
        ? { type: r.reason?.name, message: r.reason?.message, stage: r.reason?.stage, code: r.reason?.code } : { status: r.status })));
      if (loseEntryReply) {
        assert.equal(entryCommits, 1);
        assert.ok(workerRaces.some(r => r.status === 'rejected' && r.reason?.message === 'lost entry publication reply'));
      }
      const recovered = loseEntryReply ? await publisher.reconcile(rootId, launchToken, input) : undefined;
      const bytes = recovered ? await transport.get({ experimentId: plan.experiment_id,
        configurationHash: plan.configuration_hash, taskClass: 'execution' }, recovered.artifact) : winners[0].value;
      const result = JSON.parse(Buffer.from(bytes).toString());
      const checked = verifyEpochResult(input, bytes, { canonicalPlan: serializeEpochWorkPlan(plan), wireHash: epochWorkPlanHash(plan),
        rootAdmissionId: rootId, launchToken, partitionIndex: partition, codeRevision: revision,
        workerDllSha256: contentHash(await readFile(dll)), imageDigest: `sha256:${'b'.repeat(64)}`,
        inputSha256: contentHash(input), resultSha256: contentHash(bytes) });
      assert.equal(checked.knownAnswerMatched, true); assert.equal(checked.discreteLog, '203');
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' },
        UpdateExpression: 'SET cancelled = :v', ExpressionAttributeValues: { ':v': true } }));
      await assert.rejects(results.assertWorkerCurrent(rootId, launchToken, taskArn, Math.floor(Date.now() / 1000)), /no longer current/);
      await assert.rejects(publisher.publish(rootId, launchToken, input, bytes),
        (e: any) => e.name === 'TransactionCanceledException');
      await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' },
        UpdateExpression: 'SET cancelled = :v', ExpressionAttributeValues: { ':v': false } }));
      await results.assertWorkerCurrent(rootId, launchToken, taskArn, Math.floor(Date.now() / 1000));
      let committed = 0;
      const lost = { async send(command: any) {
        const response = await doc.send(command);
        if (command.input.TransactItems) { committed++; throw new Error('lost result commit response'); }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const races = await Promise.allSettled(Array.from({ length: 8 }, () =>
        new EpochResultPublisher(new EpochResultStore(lost, table), transport, () => Math.floor(Date.now() / 1000))
          .publish(rootId, launchToken, input, bytes)));
      assert.ok(races.every(r => r.status === 'rejected')); assert.equal(committed, options?.completeEntry ? 0 : 1);
      const accepted = await publisher.reconcile(rootId, launchToken, input);
      assert.equal(accepted.artifact.sha256, contentHash(bytes)); assert.equal(accepted.verified.discreteLog, '203');
      assert.deepEqual((await doc.send(new GetCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' }, ConsistentRead: true }))).Item, rootRow);
      assert.equal(result.schema_version, '14B.epoch-result.1'); assert.equal(result.partition_count, count);
      assert.equal(result.partition_index, partition); assert.equal(result.wire_plan_hash, epochWorkPlanHash(plan));
      assert.equal(result.execution_profile_hash, plan.execution_profile_hash); assert.equal(result.launch_token, launchToken);
      const directories = await readdir(workspaceRoot); assert.equal(directories.length, 1);
      const settings = JSON.parse(await readFile(join(workspaceRoot, directories[0], 'run.json'), 'utf8'));
      assert.equal(settings.batch_size, 7); assert.equal(settings.max_lease_attempts, 2); assert.equal(settings.worker_count, 1);
      const scientific = JSON.parse(Buffer.from(result.files['result.json'].base64, 'base64').toString());
      await writeFile(join(output, `result-${count}-${partition}.json`), bytes, { flag: 'wx' });
      summary.push({ count, partition, verified: scientific.verified, sha256: contentHash(bytes), entryReplyLossRecovered: !!loseEntryReply });
    }
    const completion = await inspectEpochCompletion(doc, table, results, new EpochInputArtifacts(results, transport,
      () => Math.floor(Date.now() / 1000)), publisher, rootId, serializeEpochWorkPlan(plan), epochWorkPlanHash(plan));
    const evidence = JSON.parse(completion.canonical);
    assert.equal(evidence.outcome, 'KNOWN_ANSWER_CONFIRMED'); assert.equal(evidence.partitions.length, count);
    assert.equal(evidence.allReservationsStopped, false);
    await writeFile(join(output, 'completion-' + count + '.json'), JSON.stringify(completion), { flag: 'wx' });
    // Synthetic stopped records test decision transactions, NOT ECS stop observation.
    const initial = { ...plan, experiment_id: rootId };
    initial.execution_profile_hash = executionProfileHash(initial);
    const registry: any = { inspect: async () => ({ rootAdmissionId: rootId, prepared: {
      canonical_plan: serializeEpochWorkPlan(initial), wire_plan_hash: epochWorkPlanHash(initial), envelope_hash: 'synthetic-envelope' } }) };
    const transition: any = { inspect: async () => ({ target: plan }) };
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' },
      UpdateExpression: 'SET #k = :k, #a = :zero, envelope_hash = :h, admission.#w = :w, epoch_current = :current',
      ExpressionAttributeNames: { '#k': 'kind', '#a': 'active', '#w': 'work' },
      ExpressionAttributeValues: { ':k': 'ADMISSION', ':zero': 0, ':h': 'synthetic-envelope',
        ':w': { experimentId: rootId, configurationHash: plan.configuration_hash, taskClass: 'execution' },
        ':current': { campaign: plan.campaign_id, epoch_id: plan.epoch_id, experiment_id: plan.experiment_id, wire_hash: epochWorkPlanHash(plan) } } }));
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `EXPERIMENT#${rootId}`, sk: 'METADATA' },
      UpdateExpression: 'SET configuration_hash = :h, execution_arn = :a', ExpressionAttributeValues: {
        ':h': plan.configuration_hash, ':a': `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${rootId}` } }));
    await doc.send(new PutCommand({ TableName: table, Item: { pk: `CALLBACK#${rootId}`, sk: 'EXECUTION',
      configuration_hash: plan.configuration_hash, delivered: false, task_token: 'synthetic-local-callback' },
      ConditionExpression: 'attribute_not_exists(pk)' }));
    for (const p of evidence.partitions) await doc.send(new UpdateCommand({ TableName: table,
      Key: { pk: rootRow.pk, sk: 'LAUNCH#' + p.token }, UpdateExpression: 'SET #s = :s',
      ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':s': 'STOPPED' } }));
    // Pending resource accounting permits only a scoped heartbeat, no new launch.
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' },
      UpdateExpression: 'SET #a = :one', ExpressionAttributeNames: { '#a': 'active' }, ExpressionAttributeValues: { ':one': 1 } }));
    let pendingBeats = 0;
    const heartbeatDouble = { config: { maxAttempts: async () => 1 }, send: async (command: any) => {
      assert.equal(command.constructor.name, 'SendTaskHeartbeatCommand'); pendingBeats++; return {};
    } } as unknown as SFNClient;
    assert.equal(await pollEpochCompletion(heartbeatDouble, transport, doc, table, registry, transition, results,
      new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)), publisher,
      serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000)), 'pending');
    assert.equal(pendingBeats, 1);
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' },
      UpdateExpression: 'SET #a = :zero', ExpressionAttributeNames: { '#a': 'active' }, ExpressionAttributeValues: { ':zero': 0 } }));
    let decisionCommits = 0;
    const lostDecision = { send: async (command: any) => {
      const response = await doc.send(command);
      if (command.constructor.name === 'TransactWriteCommand' && command.input.TransactItems.some((i: any) => i.Put?.Item.sk === 'EPOCH_COMPLETION')) {
        decisionCommits++; throw new Error('lost completion decision reply');
      }
      return response;
    } } as unknown as DynamoDBDocumentClient;
    const decisions = await Promise.allSettled(Array.from({ length: 8 }, () => commitEpochCompletionDecision(lostDecision,
      table, registry, transition, results, new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)),
      publisher, serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000))));
    assert.equal(decisionCommits, 1); assert.ok(decisions.every(d => d.status === 'rejected'));
    const recoveredDecision = await inspectEpochCompletionDecision(doc, table, rootId);
    await writeFile(join(output, 'decision-' + count + '.json'), JSON.stringify(recoveredDecision), { flag: 'wx' });
    let artifactPins = 0;
    const lostArtifactPin = { send: async (command: any) => {
      const response = await doc.send(command);
      if (command.constructor.name === 'TransactWriteCommand' && command.input.TransactItems.some((i: any) => i.Put?.Item.sk === 'EPOCH_COMPLETION_ARTIFACT')) {
        artifactPins++; throw new Error('lost completion artifact pin reply');
      }
      return response;
    } } as unknown as DynamoDBDocumentClient;
    await assert.rejects(publishEpochCompletionArtifact(transport, lostArtifactPin, table, registry, transition,
      results, new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)), publisher,
      serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000)), /lost completion artifact pin reply/);
    assert.equal(artifactPins, 1);
    const completionArtifact = await reconcileEpochCompletionArtifact(doc, table, rootId, transport);
    assert.equal(completionArtifact.sha256, recoveredDecision.sha256);
    await writeFile(join(output, 'completion-artifact-' + count + '.json'), JSON.stringify(completionArtifact), { flag: 'wx' });
    let callbackSends = 0, callbackOutput = '';
    const sfnDouble = { config: { maxAttempts: async () => 1 }, send: async (command: any) => {
      assert.equal(command.constructor.name, 'SendTaskSuccessCommand');
      const payload = JSON.parse(command.input.output);
      callbackOutput = command.input.output;
      assert.equal(payload.experiment_id, rootId); assert.deepEqual(payload.artifact, completionArtifact);
      callbackSends++;
      if (count === 2) throw new Error('synthetic lost callback response');
      return {};
    } } as unknown as SFNClient;
    const deliveries = await Promise.allSettled(Array.from({ length: 8 }, () => sendEpochCompletionCallback(sfnDouble,
      transport, doc, table, registry, transition, results,
      new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)), publisher,
      serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000))));
    assert.equal(callbackSends, 1);
    assert.equal(deliveries.filter(d => d.status === 'fulfilled').length, count === 1 ? 1 : 0);
    const callbackAfter = (await doc.send(new GetCommand({ TableName: table,
      Key: { pk: `CALLBACK#${rootId}`, sk: 'EXECUTION' }, ConsistentRead: true }))).Item;
    assert.equal(callbackAfter?.delivered, count === 1);
    await writeFile(join(output, 'callback-' + count + '.json'), JSON.stringify({ sdkDouble: true, callbackSends,
      acknowledged: count === 1, uncertain: count === 2 }), { flag: 'wx' });
    if (count === 2) {
      let receiptCommits = 0;
      const lostReceipt = { send: async (command: any) => {
        const response = await doc.send(command);
        if (command.constructor.name === 'TransactWriteCommand' && command.input.TransactItems.some((i: any) => i.Put?.Item.sk === 'EPOCH_CALLBACK_ACK')) {
          receiptCommits++; throw new Error('lost reconciled receipt reply');
        }
        return response;
      } } as unknown as DynamoDBDocumentClient;
      const history = { send: async (command: any) => {
        assert.equal(command.constructor.name, 'GetExecutionHistoryCommand');
        return { events: [{ type: 'TaskSucceeded', id: 12, timestamp: new Date(),
          taskSucceededEventDetails: { output: callbackOutput } }] };
      } } as unknown as SFNClient;
      await assert.rejects(reconcileEpochCallback(lostReceipt, table, rootId, transport, history), /lost reconciled receipt reply/);
      const completionRun = await advanceEpochCompletion(history, transport, lostReceipt, table, registry, transition,
        results, new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)), publisher,
        serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000));
      assert.equal(completionRun.status, 'DELIVERED'); assert.equal(completionRun.recovered, true);
      assert.equal(receiptCommits, 1); assert.equal(callbackSends, 1);
      const mainCoordinator = new ExecutionCoordinator(doc, { inspect: async () =>
        (await doc.send(new GetCommand({ TableName: table, Key: { pk: rootRow.pk, sk: 'STATE' }, ConsistentRead: true }))).Item
      } as any, { launch: async () => { throw new Error('legacy launch must not run'); } } as any, transport, {} as any, history,
      { tick: async () => pollEpochCompletion(history, transport, doc, table, registry, transition, results,
        new EpochInputArtifacts(results, transport, () => Math.floor(Date.now() / 1000)), publisher,
        serializeEpochWorkPlan(plan), epochWorkPlanHash(plan), () => Math.floor(Date.now() / 1000)) });
      assert.equal(await mainCoordinator.tick(rootId, Math.floor(Date.now() / 1000)), 'complete');
      assert.equal(callbackSends, 1);
      await writeFile(join(output, 'callback-reconciled.json'), JSON.stringify({ sdkDouble: true, receiptCommits,
        callbackSends, coordinatorRecovered: completionRun.recovered, decisionSha256: completionRun.decisionSha256 }), { flag: 'wx' });
    }
    // Real DynamoDB negative case: user cancellation need not have reached the
    // admission latch yet. Complete artifacts must not hide that cancellation.
    await doc.send(new UpdateCommand({ TableName: table, Key: { pk: `EXPERIMENT#${rootId}`, sk: 'METADATA' },
      UpdateExpression: 'SET #s = :s', ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'CANCELLED' } }));
    await assert.rejects(inspectEpochCompletion(doc, table, results, new EpochInputArtifacts(results, transport,
      () => Math.floor(Date.now() / 1000)), publisher, rootId, serializeEpochWorkPlan(plan), epochWorkPlanHash(plan)), /workflow not active/);
  }
  await writeFile(join(output, 'summary.json'), JSON.stringify({ syntheticLocalProvenance: true, summary }, null, 2), { flag: 'wx' });
  assert.equal(objects.size, 7); // Two inputs, three partition outputs, two workflow completion artifacts.
  console.log(JSON.stringify({ mode: 'scientific', passed: true, actualCSharpProcesses: 3,
    publishedAndReconciledArtifacts: objects.size, pinnedInputAssignments: 3, completeEntry: options?.completeEntry ?? false,
    s3SdkDouble: true, workflowCancellationCases: 2, recoveredCompletionDecisions: 2,
    recoveredCompletionArtifacts: 2, callbackSdkDoubleAttempts: 2, recoveredCallbackReceipts: 1, output, cloudCalls: false }));
}
