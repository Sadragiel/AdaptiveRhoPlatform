import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { CreateTableCommand, DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { scientificStagesV2, scientificWorkKeyV2, ScientificStageV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { bootstrapScientificWorkerV2 } from '../lib/scientific-worker-bootstrap-v2.js';
import { resolve } from 'node:path';
import { runBoundedProcess } from '../lib/scientific-worker.js';

async function main() {
  const [endpoint, mode] = process.argv.slice(2);
  assert.equal(process.argv.length, 4); assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(['create', 'resume'].includes(mode));
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' },
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
  const doc = DynamoDBDocumentClient.from(raw), table = 'stage-local', id = 'v2-stage-fixture';
  const clock = () => 1_800_000_000, hash = `sha256:${'b'.repeat(64)}`, image = `sha256:${'a'.repeat(64)}`;
  const envelope: CampaignEnvelopeV2 = { version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
    maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2,
    stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: image, taskDeadlineSeconds: 60 }])) as CampaignEnvelopeV2['stages'],
    stopGraceSeconds: 60, overheadMicroUsd: 1000, maximumMicroUsd: 1_000_000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: clock() + 10000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const store = new ScientificCampaignStoreV2(doc, table, clock);
  const get = async (pk: string, sk: string) => (await doc.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item;
  const arn = (n: number) => `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${n.toString(16).padStart(32, '0')}`;
  const objects = new Map<string, Uint8Array>();
  const result = (stage: ScientificStageV2, dependencies: StageArtifactV2[]) => {
    const prefix = scientificWorkKeyV2(id, hash, stage), bytes = Buffer.from(JSON.stringify({ valid: true, stage }));
    const file = { path: 'manifest.json', key: `${prefix}/objects/${contentHash(bytes).slice(7)}`, version_id: 'local-file', sha256: contentHash(bytes), bytes: bytes.length };
    objects.set(file.key, bytes);
    const manifest = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage, experiment_id: id,
      configuration_hash: hash, image_digest: image, dependencies, files: [file] }));
    const artifact = { stage, experiment_id: id, configuration_hash: hash, key: `${prefix}/manifest.json`, version_id: 'local-manifest', sha256: contentHash(manifest) };
    objects.set(artifact.key, manifest); return artifact;
  };
  const generation = result('generation', []), evaluation = result('evaluation', [generation]);
  const body = (stage: ScientificStageV2, dependencies: StageArtifactV2[]) => JSON.stringify({ schema_version: '2.0.0',
    task_class: stage, experiment_id: id, configuration_hash: hash, task_token: 'synthetic-private-token', dependencies });
  const g = body('generation', []), e = body('evaluation', [generation]);
  const read = async (key: string, version: string) => { assert.ok(['local-file', 'local-manifest'].includes(version)); const bytes = objects.get(key); assert.ok(bytes); return bytes; };
  const initialSettingsBytes = Buffer.from('{}'), initialSettingsHash = contentHash(initialSettingsBytes);
  const initialDispatch = { version: '14B.scientific-dispatch.2' as const,
    cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    image_digest: image, code_revision: 'a'.repeat(40), deadline: clock() + 60,
    settings: { key: `${scientificWorkKeyV2(id, hash, 'generation')}/settings/${initialSettingsHash.slice(7)}`,
      version_id: 'local-file', sha256: initialSettingsHash, bytes: 2 } };
  objects.set(initialDispatch.settings.key, initialSettingsBytes);
  // Explicit scientific-validation double. Tests storage acceptance, not mathematical validity.
  const ports = { read, validatorHash: `sha256:${'c'.repeat(64)}`, async validate(_m: unknown, files: ReadonlyMap<string, Uint8Array>) {
    assert.equal(JSON.parse(Buffer.from(files.get('manifest.json')!).toString()).valid, true);
  } };
  try {
    for (let n = 0; ; n++) { try { await raw.send(new ListTablesCommand({})); break; } catch (error) { if (n === 30) throw error; await delay(250); } }
    if (mode === 'create') {
      await raw.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }] }));
      await store.register(id, hash, envelope, rates, clock() + 9000);
      await assert.rejects(store.reserveInputs(e, 'evaluation', 'early', read), /accepted result absent/);
      assert.equal((await store.inspect(id)).state.attempts.length, 0);
      let lost = false;
      const uncertain = new ScientificCampaignStoreV2({ config: doc.config, async send(command: any) {
        const answer = await doc.send(command);
        if (!lost && command.constructor.name === 'TransactWriteCommand') { lost = true; throw new Error('lost committed reply'); }
        return answer;
      } } as any, table, clock);
      await assert.rejects(uncertain.reserveInputs(g, 'generation', 'g0', read), /lost committed/);
      const replay = await Promise.all(Array.from({ length: 8 }, () => store.reserveInputs(g, 'generation', 'g0', read)));
      assert.ok(replay.every(v => !v.created));
      assert.equal((await store.inspect(id)).state.attempts.length, 1);
      const binding = await get(`SCIENTIFIC_CAMPAIGN#${id}`, 'INPUT_BINDING#g0');
      assert.ok(!JSON.stringify(binding).includes('synthetic-private-token'));
      await assert.rejects(store.reserveInputs(g, 'generation', 'duplicate-active', read), /already active/);
      await assert.rejects(store.acceptStageResult(g, 'generation', 'g0', generation, ports), /not stopped/);
      lost = false;
      await assert.rejects(uncertain.bindDispatch(g, 'generation', 'g0', initialDispatch, read), /lost committed/);
      assert.deepEqual((await store.inspectDispatch(g, 'generation', 'g0')).dispatch, initialDispatch);
      await assert.rejects(store.bindDispatch(g, 'generation', 'g0', initialDispatch, read));
      await store.attach(id, 'g0', arn(0));
      await assert.rejects(store.claimWorker(g, 'generation', 'g0', arn(99)), /mismatched/);
      const claims = await Promise.allSettled(Array.from({ length: 8 }, () => store.claimWorker(g, 'generation', 'g0', arn(0))));
      assert.equal(claims.filter(c => c.status === 'fulfilled').length, 1);
      assert.equal((await get(`SCIENTIFIC_WORKER_CLAIM#${id}#generation`, 'g0'))?.version, '14B.scientific-worker-claim.3');
      assert.equal(await get(`SCIENTIFIC_CAMPAIGN#${id}`, 'WORKER_CLAIM#g0'), undefined);
      await store.releaseStopped(id, 'g0', { taskArn: arn(0), lastStatus: 'STOPPED' });
      await assert.rejects(store.acceptStageResult(g, 'generation', 'g0', generation,
        { ...ports, async validate() { throw new Error('invalid science fixture'); } }), /invalid science/);
      await assert.rejects(store.completed(id, 'generation'), /absent/);
      lost = false;
      await assert.rejects(uncertain.acceptStageResult(g, 'generation', 'g0', generation, ports), /lost committed/);
      console.log('STAGE_CREATE_PASS atomic input reservation; replay; validator refusal; lost accepted-result reply');
    } else {
      assert.deepEqual(await store.completed(id, 'generation'), generation);
      assert.deepEqual((await store.inspectDispatch(g, 'generation', 'g0')).dispatch, initialDispatch);
      await store.inspectWorkerClaim(g, 'generation', 'g0', arn(0));
      await assert.rejects(store.claimWorker(g, 'generation', 'g0', arn(0)), /inactive/);
      await assert.rejects(store.acceptStageResult(g, 'generation', 'g0', generation, ports));
      await assert.rejects(store.reserveInputs(g, 'generation', 'late-generation', read));
      const before = await store.inspect(id), monthKey = `MONTH#${before.registration.month}`;
      const monthBefore = await get(monthKey, 'EXECUTION_RESERVATIONS');
      const writes = await Promise.allSettled(Array.from({ length: 8 }, () => store.reserveInputs(e, 'evaluation', 'e0', read)));
      assert.ok(writes.some(v => v.status === 'fulfilled'));
      assert.equal((await store.inspect(id)).state.attempts.length, 2);
      assert.deepEqual(await store.reserveInputs(e, 'evaluation', 'e0', read), { created: false });
      await assert.rejects(store.reserveInputs(e.replace('synthetic-private-token', 'different-token'), 'evaluation', 'e0', read), /binding/);
      await store.attach(id, 'e0', arn(1));
      const lostClaim = new ScientificCampaignStoreV2({ config: doc.config, async send(command: any) {
        const value = await doc.send(command);
        if (command.constructor.name === 'TransactWriteCommand') throw new Error('lost claim reply');
        return value;
      } } as any, table, clock);
      await assert.rejects(lostClaim.claimWorker(e, 'evaluation', 'e0', arn(1)), /lost claim/);
      await store.inspectWorkerClaim(e, 'evaluation', 'e0', arn(1));
      await assert.rejects(store.claimWorker(e, 'evaluation', 'e0', arn(1)));
      await store.releaseStopped(id, 'e0', { taskArn: arn(1), lastStatus: 'STOPPED' });
      // Cancellation committed while validating a result invalidates final CAS.
      await assert.rejects(store.acceptStageResult(e, 'evaluation', 'e0', evaluation,
        { ...ports, async validate(m, files) { await ports.validate(m, files); await store.cancel(id); } }));
      await assert.rejects(store.completed(id, 'evaluation'), /absent/);
      assert.equal((await store.inspect(id)).state.cancelled, true);
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 0);
      assert.deepEqual(await get(monthKey, 'EXECUTION_RESERVATIONS'), monthBefore);
      await assert.rejects(store.acceptStageResult('', 'execution', 'e0', evaluation, ports), /aggregate/);
      console.log('STAGE_RESUME_PASS accepted result after restart; next-stage CAS; token binding; cancel/result race; no money refund');
      // Separate fresh campaign: never run a process on the lost-claim path.
      const monitorId = 'v2-monitor-fixture', monitorBody = g.replace(id, monitorId);
      await store.register(monitorId, hash, envelope, rates, clock() + 9000);
      await store.reserveInputs(monitorBody, 'generation', 'm0', read);
      const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
      const host = { cluster, task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
        image_digest: image, code_revision: 'a'.repeat(40), deadline: clock() + 10, workspaceBase: resolve(__dirname, '../../artifacts/step14b'),
        metadataUri: 'http://169.254.170.2/v4/synthetic-container' };
      const settingsBytes = Buffer.from('{}'), settingsHash = contentHash(settingsBytes);
      const settings = { key: `${scientificWorkKeyV2(monitorId, hash, 'generation')}/settings/${settingsHash.slice(7)}`,
        version_id: 'local-file', sha256: settingsHash, bytes: settingsBytes.length };
      objects.set(settings.key, settingsBytes);
      const dispatch = { version: '14B.scientific-dispatch.2' as const, cluster, task_definition: host.task_definition,
        image_digest: image, code_revision: host.code_revision, deadline: host.deadline, settings };
      await assert.rejects(lostClaim.bindDispatch(monitorBody, 'generation', 'm0', dispatch, read), /lost claim/);
      assert.deepEqual((await store.inspectDispatch(monitorBody, 'generation', 'm0')).dispatch, dispatch);
      await assert.rejects(store.bindDispatch(monitorBody, 'generation', 'm0', dispatch, read));
      await store.attach(monitorId, 'm0', arn(3));
      const container = { Name: 'worker', DockerId: 'synthetic-container', Type: 'NORMAL', ImageID: image,
        KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
      const task = { Cluster: cluster, TaskARN: arn(3), Family: 'adaptive-rho-dev-worker', Revision: '1', LaunchType: 'FARGATE',
        KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] };
      const metadata = async (url: string) => url === host.metadataUri ? container : task;
      let executed = false;
      await assert.rejects(bootstrapScientificWorkerV2(store, monitorBody, 'generation', 'm0', host,
        read, new AbortController().signal, async (_workspace, signal) => {
          executed = true;
          const cancellation = delay(100).then(() => store.cancel(monitorId));
          try {
            return await runBoundedProcess({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'],
              cwd: process.cwd(), timeoutMilliseconds: 8000, signal });
          } finally { await cancellation; }
        }, clock, metadata));
      assert.equal(executed, true);
      assert.equal((await store.inspect(monitorId)).state.cancelled, true);
      // Synthetic ECS STOPPED observation only after the real child has exited.
      await store.releaseStopped(monitorId, 'm0', { taskArn: arn(3), lastStatus: 'STOPPED' });
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 0);
      console.log('MONITOR_DB_PASS durable cancellation stopped actual child; no callback/result accepted');
      const legacyId = 'v2-legacy-claim-fixture', legacyBody = g.replace(id, legacyId);
      await store.register(legacyId, hash, envelope, rates, clock() + 9000);
      await store.reserveInputs(legacyBody, 'generation', 'old-attempt', read);
      await store.attach(legacyId, 'old-attempt', arn(4));
      await doc.send(new PutCommand({ TableName: table, Item: { pk: `SCIENTIFIC_CAMPAIGN#${legacyId}`,
        sk: 'WORKER_CLAIM#old-attempt', version: '14B.scientific-worker-claim.2' }, ConditionExpression: 'attribute_not_exists(pk)' }));
      await assert.rejects(store.claimWorker(legacyBody, 'generation', 'old-attempt', arn(4)));
      assert.equal(await get(`SCIENTIFIC_WORKER_CLAIM#${legacyId}#generation`, 'old-attempt'), undefined);
      assert.equal((await get(`SCIENTIFIC_CAMPAIGN#${legacyId}`, 'WORKER_CLAIM#old-attempt'))?.version, '14B.scientific-worker-claim.2');
      await store.cancel(legacyId);
      await store.releaseStopped(legacyId, 'old-attempt', { taskArn: arn(4), lastStatus: 'STOPPED' });
      assert.equal((await get('EXECUTION_GLOBAL', 'CAPACITY'))?.active, 0);
      console.log('CLAIM_ISOLATION_PASS new partition; legacy attempt cannot restart; no legacy deletion');
    }
  } finally { raw.destroy(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
