/** Local replay of real scientific outputs into the durable acceptance store.
 * Not a cloud worker: image, S3 versions and ECS observations are test doubles.
 * Validation is of this pinned pre-existing local run, not arbitrary new output.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { CreateTableCommand, DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { CampaignEnvelopeV2 } from '../lib/scientific-campaign-v2.js';
import { scientificStagesV2, scientificWorkKeyV2, StageArtifactV2 } from '../lib/scientific-work-contract-v2.js';
import { StageManifestV2 } from '../lib/scientific-stage-inputs-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { runScientificPythonStageV2 } from '../lib/scientific-python-stage-v2.js';
import { runBoundedProcess } from '../lib/scientific-worker.js';
import { executeLocalPartitions } from './scientific-execution-chain-local.js';

async function main() {
  const [endpoint, mode, runId, option, evidenceRoot] = process.argv.slice(2);
  assert.ok(process.argv.length === 5 || (process.argv.length === 7 && option === 'real-training'));
  const realTraining = option === 'real-training';
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(['create', 'resume'].includes(mode)); assert.match(runId, /^[a-f0-9]{32}$/);
  const project = resolve(__dirname, '../..'), root = resolve(project, 'artifacts/step14b', `scientific-v2-${runId}`);
  const confined = (base: string, relative: string) => { const p = resolve(base, relative); assert.ok(p.startsWith(base + sep)); return p; };
  const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
  const transfer = realTraining ? confined(resolve(project, 'artifacts/step14b'), `${evidenceRoot?.split(/[\\/]/).at(-1)}/generation-transfer.json`) : '';
  if (realTraining) assert.equal(resolve(evidenceRoot, 'generation-transfer.json'), transfer);
  const auditScript = resolve(project, 'scripts/verify-step14b-scientific-local-v2.py');
  // Actual bounded, read-only semantic checks in a separate Python process.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AWS_')));
  Object.assign(env, { PYTHONPATH: resolve(project, 'python'), OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' });
  const audit = JSON.parse(execFileSync(resolve(project, '.venv/Scripts/python.exe'), [auditScript, '--run-id', runId],
    { env, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 }));
  assert.equal(audit.candidate_math_and_exact_labels_checked, 40); assert.equal(audit.solver_equation_checked, true);
  const validatorHash = contentHash(readFileSync(auditScript));
  const id = `v2-${runId}`, hash = json(resolve(root, 'generation.json')).configuration_hash;
  const image = `sha256:${'a'.repeat(64)}`, clock = () => 1_800_000_000;
  const envelope: CampaignEnvelopeV2 = { version: '14B.campaign.2', region: 'us-east-1', environment: 'dev',
    maxTaskStarts: 8, maxConcurrentTasks: 2, maxExecutionStarts: 3, vcpu: 1, memoryGiB: 2,
    stages: Object.fromEntries(scientificStagesV2.map(s => [s, { imageDigest: image, taskDeadlineSeconds: 60 }])) as CampaignEnvelopeV2['stages'],
    stopGraceSeconds: 60, overheadMicroUsd: 1000, maximumMicroUsd: 1_000_000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: clock() + 10000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const objects = new Map<string, Uint8Array>(), refs: StageArtifactV2[] = [], snapshots: any[] = [];
  const bodies: string[] = [];
  for (const stage of scientificStagesV2) {
    const checkpointBytes = readFileSync(resolve(root, `${stage}.json`));
    assert.equal(contentHash(checkpointBytes), audit.stage_snapshot_hashes.find((s: any) => s.stage === stage)?.sha256);
    const checkpoint = JSON.parse(checkpointBytes.toString('utf8')); snapshots.push(checkpoint);
    assert.equal(checkpoint.configuration_hash, hash);
    bodies.push(JSON.stringify({ schema_version: '2.0.0', task_class: stage, experiment_id: id,
      configuration_hash: hash, dependencies: [...refs], task_token: 'synthetic-local-token' }));
    const out = confined(root, checkpoint.output), prefix = scientificWorkKeyV2(id, hash, stage);
    const files = checkpoint.files.map((f: any) => {
      const bytes = readFileSync(confined(out, f.path));
      assert.equal(bytes.length, f.bytes); assert.equal(contentHash(bytes), f.sha256);
      const key = `${prefix}/objects/${f.sha256.slice(7)}`; objects.set(key, bytes);
      return { ...f, key, version_id: 'local-v1' };
    });
    const manifest = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage, experiment_id: id,
      configuration_hash: hash, image_digest: image, dependencies: [...refs], files }));
    const ref = { stage, experiment_id: id, configuration_hash: hash, key: `${prefix}/manifest.json`, version_id: 'local-v1', sha256: contentHash(manifest) };
    objects.set(ref.key, manifest); refs.push(ref);
  }
  const read = async (key: string, version: string) => { assert.equal(version, 'local-v1'); const bytes = objects.get(key); assert.ok(bytes); return bytes; };
  if (realTraining && mode === 'resume') {
    const saved = json(transfer); refs[0] = saved.generation;
    for (const [key, value] of saved.objects) objects.set(key, Buffer.from(value, 'base64'));
  }
  const ports = { read, validatorHash, async validate(m: StageManifestV2, files: ReadonlyMap<string, Uint8Array>) {
    // Accept only the exact bytes covered by the successful semantic audit.
    const expected = snapshots[scientificStagesV2.indexOf(m.stage)].files;
    assert.equal(files.size, expected.length);
    for (const f of expected) { const bytes = files.get(f.path); assert.ok(bytes); assert.equal(bytes.length, f.bytes); assert.equal(contentHash(bytes), f.sha256); }
  } };
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' }, requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
  const doc = DynamoDBDocumentClient.from(raw), table = 'scientific-artifacts-local';
  const store = new ScientificCampaignStoreV2(doc, table, clock);
  try {
    for (let n = 0; ; n++) { try { await raw.send(new ListTablesCommand({})); break; } catch (e) { if (n === 30) throw e; await delay(250); } }
    if (mode === 'create') {
      await raw.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST',
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }] }));
      await store.register(id, hash, envelope, rates, clock() + 9000);
      await store.bindWorkflow(id, hash, 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:local-chain');
    }
    const boundary = realTraining ? 1 : 2;
    const start = mode === 'create' ? 0 : boundary, end = mode === 'create' ? boundary : 4;
    for (let i = 0; i < start; i++) assert.deepEqual(await store.completed(id, scientificStagesV2[i]), refs[i]);
    for (let i = start; i < end; i++) {
      const stage = scientificStagesV2[i], attempt = `attempt-${i}`;
      if (realTraining && i >= 1) bodies[i] = JSON.stringify({ schema_version: '2.0.0', task_class: stage,
        experiment_id: id, configuration_hash: hash, dependencies: refs.slice(0, i), task_token: 'synthetic-new-selection-token' });
      assert.deepEqual(await store.reserveInputs(bodies[i], stage, attempt, read), { created: true });
      const arn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${i.toString(16).padStart(32, '0')}`;
      if (realTraining && (stage === 'generation' || stage === 'evaluation' || stage === 'training' || stage === 'selection')) {
        const settings = json(resolve(project, stage === 'generation' ? 'configs/generation/step06-smoke.json' : stage === 'evaluation' ? 'configs/spectral/step07-smoke.json' : stage === 'training' ? 'configs/neural/step08-calibration.json' : 'configs/selection/step09-smoke.json'));
        if (stage === 'generation') Object.assign(settings, { experiment_id: id, output_root: 'artifacts/generation', r_values: [8], pool_size_per_context_per_r: 4 });
        else if (stage === 'evaluation') Object.assign(settings, { experiment_id: id, input_root: 'artifacts/generation',
          output_root: 'artifacts/evaluation', sample_counts: [64, 128], repeats: 2 });
        else if (stage === 'training') Object.assign(settings, { experiment_id: id, candidate_root: 'artifacts/generation', label_root: 'artifacts/evaluation',
          output_root: 'artifacts/training', hidden_size: 8, epochs: 2, patience: 2, top_k: 1 });
        else {
          const source = confined(root, snapshots[0].output);
          const entry = json(resolve(source, 'manifest.json')).entries.find((e: any) => json(confined(source, e.context_path)).split === 'test');
          assert.ok(entry);
          const candidates = readFileSync(confined(source, entry.candidate_path), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
          const authored = candidates.find(c => c.family === 'structured'); assert.ok(authored);
          Object.assign(settings, { experiment_id: id, candidate_root: 'artifacts/generation', model_root: 'artifacts/training',
            output_root: 'artifacts/selection', context_indices: [entry.context_index], allowed_r: [8],
            hand_authored_candidate_ids: [authored.candidate_id], sample_counts: [64, 128], sample_repeats: 2, probe_steps: 32, probe_repeats: 2 });
        }
        const bytes = Buffer.from(JSON.stringify(settings)), prefix = scientificWorkKeyV2(id, hash, stage);
        const settingsKey = `${prefix}/settings/${contentHash(bytes).slice(7)}`;
        objects.set(settingsKey, bytes);
        const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
        await store.bindDispatch(bodies[i], stage, attempt, { version: '14B.scientific-dispatch.2', cluster,
          task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
          image_digest: image, code_revision: 'a'.repeat(40), deadline: clock() + 60,
          settings: { key: settingsKey, version_id: 'local-v1', bytes: bytes.length, sha256: contentHash(bytes) } }, read);
        await store.attach(id, attempt, arn);
        const container = { Name: 'worker', DockerId: 'synthetic', Type: 'NORMAL', ImageID: image, KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
        const task = { Cluster: cluster, TaskARN: arn, Family: 'adaptive-rho-dev-worker', Revision: '1', LaunchType: 'FARGATE',
          KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] };
        const python = resolve(project, '.venv/Scripts/python.exe'), pythonSource = resolve(project, 'python');
        const generatorDll = resolve(project, 'src/AdaptiveRho.Cli/bin/Release/net8.0/AdaptiveRho.Cli.dll');
        const published = new Set<string>();
        const completed = await runScientificPythonStageV2(store, bodies[i], stage, attempt,
          { image_digest: image, code_revision: 'a'.repeat(40), workspaceBase: resolve(project, 'artifacts/step14b'),
            metadataUri: 'http://169.254.170.2/v4/synthetic' }, { python, pythonSource, timeoutMilliseconds: 60000,
              dotnet: 'C:/Program Files/dotnet/dotnet.exe', generatorDll, generatorDllSha256: contentHash(readFileSync(generatorDll)) },
          { read, async putIfAbsent(key, value) {
            assert.ok(!published.has(key)); published.add(key); objects.set(key, Buffer.from(value)); return 'local-v1';
          } }, new AbortController().signal, clock, async url => url.endsWith('/task') ? task : container);
        const result = completed.output; refs[i] = completed.artifact;
        // Exit of the real child is observed; ECS STOPPED below remains an explicit double.
        await store.releaseStopped(id, attempt, { taskArn: arn, lastStatus: 'STOPPED' });
        await store.acceptStageResult(bodies[i], stage, attempt, refs[i], { read,
          validatorHash: contentHash(readFileSync(resolve(project, stage === 'generation' ? 'python/adaptive_rho/scientific_generation_worker_v2.py' : stage === 'evaluation' ? 'python/adaptive_rho/scientific_local_v2.py'
            : `python/adaptive_rho/${stage === 'training' ? 'neural' : 'selection'}/validate.py`))),
          async validate(_manifest, actual) {
            assert.equal(actual.size, result.files.length);
            for (const f of result.files) {
              assert.equal(contentHash(actual.get(f.path)!), f.sha256);
              assert.equal(contentHash(readFileSync(confined(result.directory, f.path))), f.sha256);
            }
            await runBoundedProcess({ executable: python, cwd: result.directory, signal: new AbortController().signal,
              timeoutMilliseconds: 30000, args: ['-I', '-c',
                stage === 'generation'
                  ? "import sys;sys.path.insert(0,sys.argv[1]);from pathlib import Path;from adaptive_rho.scientific_generation_worker_v2 import run;root=Path(sys.argv[2]).parent.parent;run(root,root/'stage-settings.json')"
                  : stage === 'evaluation'
                  ? "import sys;sys.path.insert(0,sys.argv[1]);from pathlib import Path;from adaptive_rho.scientific_local_v2 import validate_training_inputs;p=Path(sys.argv[2]);validate_training_inputs(p.parent/'generation',p)"
                  : stage === 'training'
                  ? "import sys;sys.path.insert(0,sys.argv[1]);from pathlib import Path;from adaptive_rho.neural.validate import validate;validate(Path(sys.argv[2]))"
                  : "import sys;sys.path.insert(0,sys.argv[1]);from pathlib import Path;from adaptive_rho.selection.validate import validate;root=Path(sys.argv[2]).parent.parent;validate(root/'stage-settings.json',root)",
                pythonSource, result.directory] });
            for (const f of result.files) assert.equal(contentHash(readFileSync(confined(result.directory, f.path))), f.sha256);
          } });
        assert.deepEqual(await store.completed(id, stage), refs[i]);
        if (stage === 'training') await assert.rejects(store.reserveInputs(bodies[3], 'selection', 'stale-selection', read));
        console.log(JSON.stringify({ actualStage: stage, directory: result.directory, files: result.files.length,
          publicationVerified: true,
          staleOriginalModelSelectionRejected: stage === 'training', accepted: true, awsCalls: 0 }));
        continue;
      }
      await store.attach(id, attempt, arn);
      await store.claimWorker(bodies[i], stage, attempt, arn);
      await store.releaseStopped(id, attempt, { taskArn: arn, lastStatus: 'STOPPED' });
      await store.acceptStageResult(bodies[i], stage, attempt, refs[i], ports);
      assert.deepEqual(await store.completed(id, stage), refs[i]);
    }
    assert.equal((await store.inspect(id)).state.attempts.length, end);
    if (realTraining && mode === 'create') writeFileSync(transfer, JSON.stringify({ generation: refs[0],
      objects: [...objects].map(([key, bytes]) => [key, Buffer.from(bytes).toString('base64')]) }), { flag: 'wx' });
    if (mode === 'resume') {
      const callbackWorkflow = 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:local-chain';
      await assert.rejects(store.claimStageCallback(bodies[0].replace('synthetic-local-token', 'wrong-token'), 'generation', callbackWorkflow), /mismatch/);
      assert.deepEqual(await store.claimStageCallback(bodies[0], 'generation', callbackWorkflow), refs[0]);
      await assert.rejects(store.claimStageCallback(bodies[0], 'generation', callbackWorkflow));
      console.log(JSON.stringify({ callbackIntentInsertOnce: true, wrongTokenRefused: true, noActualCallbackSent: true }));
      await assert.rejects(store.acceptStageResult(bodies[4], 'execution', 'attempt-4', refs[4], ports), /aggregate/);
      await assert.rejects(store.reserveInputs(bodies[5], 'reduction', 'early-reduction', read),
        realTraining ? /dependency not the accepted completion/ : /accepted result absent/);
      assert.equal((await store.inspect(id)).state.attempts.length, end);
      if (realTraining) refs[4] = await executeLocalPartitions({ project, evidenceRoot, endpoint, raw, doc, table,
        store, refs, objects, read, clock });
      if (!realTraining) {
        const members = [];
        for (let n = 0; n < 2; n++) {
          const attempt = `aggregate-worker-${n}`;
          const taskArn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${(10 + n).toString(16).padStart(32, '0')}`;
          await store.reserveInputs(bodies[4], 'execution', attempt, read);
          await store.attach(id, attempt, taskArn);
          await store.claimWorker(bodies[4], 'execution', attempt, taskArn);
          const claim = await store.inspectWorkerClaim(bodies[4], 'execution', attempt, taskArn);
          const binding = (await doc.send(new GetCommand({ TableName: table, ConsistentRead: true,
            Key: { pk: `SCIENTIFIC_CAMPAIGN#${id}`, sk: `INPUT_BINDING#${attempt}` } }))).Item!;
          members.push({ attempt, taskArn, inputDigest: binding.digest, claimDigest: claim.digest });
        }
        const receipt = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage: 'execution',
          experiment_id: id, configuration_hash: hash, members }));
        const prefix = scientificWorkKeyV2(id, hash, 'execution'), sha256 = contentHash(receipt);
        const receiptKey = `${prefix}/objects/${sha256.slice(7)}`;
        objects.set(receiptKey, receipt);
        const manifest = JSON.parse(Buffer.from(await read(refs[4].key, refs[4].version_id)).toString('utf8'));
        manifest.files.push({ path: 'execution-attempts.json', key: receiptKey, version_id: 'local-v1', bytes: receipt.length, sha256 });
        const bytes = Buffer.from(JSON.stringify(manifest));
        objects.set(refs[4].key, bytes);
        refs[4] = { ...refs[4], sha256: contentHash(bytes) };
        const aggregatePorts = { ...ports, async validate(m: StageManifestV2, files: ReadonlyMap<string, Uint8Array>) {
          const original = new Map(files); original.delete('execution-attempts.json');
          await ports.validate(m, original); // pinned, previously audited solver bytes, NOT a fresh distributed run
        } };
        await assert.rejects(store.acceptExecutionAggregate(bodies[4], refs[4], aggregatePorts), /not stopped/);
        await store.releaseStopped(id, members[0].attempt, { taskArn: members[0].taskArn, lastStatus: 'STOPPED' });
        await assert.rejects(store.acceptExecutionAggregate(bodies[4], refs[4], aggregatePorts), /not stopped/);
        await store.releaseStopped(id, members[1].attempt, { taskArn: members[1].taskArn, lastStatus: 'STOPPED' });
        await store.acceptExecutionAggregate(bodies[4], refs[4], aggregatePorts);
        assert.deepEqual(await store.completed(id, 'execution'), refs[4]);
        await assert.rejects(store.acceptExecutionAggregate(bodies[4], refs[4], aggregatePorts));
        await assert.rejects(store.reserveInputs(bodies[4], 'execution', 'late-worker', read));
        assert.equal((await store.inspect(id)).state.attempts.length, 6);
        console.log(JSON.stringify({ aggregateStoreAcceptance: true, members: 2, runningWorkerRefused: true,
          duplicateAndLateReservationRefused: true, solverEvidence: 'previously audited fixture, not fresh execution', awsCalls: 0 }));
      }
      const watchdogId = `v2-watchdog-${runId}`, watchdogAttempt = 'watchdog-attempt';
      const watchdogBody = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: watchdogId,
        configuration_hash: hash, dependencies: [], task_token: 'local-watchdog-token' });
      await store.register(watchdogId, hash, envelope, rates, clock() + 9000);
      const workflowArn = 'arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:local';
      await store.bindWorkflow(watchdogId, hash, workflowArn);
      await store.inspectWorkflow(watchdogId, hash, workflowArn);
      await assert.rejects(store.bindWorkflow(watchdogId, hash, workflowArn));
      await assert.rejects(store.inspectWorkflow(watchdogId, hash, workflowArn + '-other'));
      await store.reserveInputs(watchdogBody, 'generation', watchdogAttempt, read);
      const bytes = Buffer.from('{}'), settingsKey = `${scientificWorkKeyV2(watchdogId, hash, 'generation')}/settings/${contentHash(bytes).slice(7)}`;
      objects.set(settingsKey, bytes);
      await store.bindDispatch(watchdogBody, 'generation', watchdogAttempt, { version: '14B.scientific-dispatch.2',
        cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
        task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
        image_digest: image, code_revision: 'a'.repeat(40), deadline: clock() + 60,
        settings: { key: settingsKey, version_id: 'local-v1', bytes: bytes.length, sha256: contentHash(bytes) } }, read);
      const watchdogArn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${'f'.repeat(32)}`;
      const launchToken = '11111111-1111-4111-8111-111111111111';
      await store.claimLaunch(watchdogBody, 'generation', watchdogAttempt, workflowArn, launchToken);
      await assert.rejects(store.claimLaunch(watchdogBody, 'generation', watchdogAttempt, workflowArn, launchToken));
      const pendingLaunch = await store.inspectLaunch(watchdogId, watchdogAttempt);
      assert.equal(pendingLaunch.owner.taskArn, null);
      assert.equal(pendingLaunch.launchToken, launchToken);
      assert.ok(!JSON.stringify(pendingLaunch).includes('local-watchdog-token'));
      await store.attach(watchdogId, watchdogAttempt, watchdogArn);
      const workerView = await store.workerBody(watchdogId, watchdogAttempt);
      assert.ok(!workerView.includes('local-watchdog-token'));
      assert.equal((await store.inspectDispatch(workerView, 'generation', watchdogAttempt)).digest, pendingLaunch.dispatchDigest);
      await store.claimWorker(workerView, 'generation', watchdogAttempt, watchdogArn);
      await store.inspectWorkerClaim(watchdogBody, 'generation', watchdogAttempt, watchdogArn);
      await assert.rejects(store.claimLaunch(workerView, 'generation', watchdogAttempt, workflowArn, launchToken), /no callback token/);
      console.log(JSON.stringify({ workerHashViewParity: true, callbackCapabilityNotDistributed: true, awsCalls: 0 }));
      assert.equal((await store.inspectLaunch(watchdogId, watchdogAttempt)).owner.taskArn, watchdogArn);
      console.log(JSON.stringify({ launchIntentInsertOnce: true, tokenFreeRecovery: true, awsCalls: 0 }));
      assert.equal((await store.watchdogBinding(watchdogId, watchdogAttempt)).owner.taskArn, watchdogArn);
      await assert.rejects(store.stopIntent(watchdogId, watchdogAttempt, watchdogArn, clock()), /cancelled/);
      await store.cancel(watchdogId);
      assert.equal(await store.stopIntent(watchdogId, watchdogAttempt, watchdogArn, clock()), clock());
      assert.equal(await store.stopIntent(watchdogId, watchdogAttempt, watchdogArn, clock() + 1), clock());
      await store.releaseStopped(watchdogId, watchdogAttempt, { taskArn: watchdogArn, lastStatus: 'STOPPED' });
      assert.equal((await store.inspect(watchdogId)).state.attempts.length, 1);
      console.log(JSON.stringify({ watchdogDurableIntent: true, tokenFreeBinding: true, firstTimestampPreserved: true, awsCalls: 0 }));
      console.log(JSON.stringify({ workflowBindingInsertOnce: true, duplicateAndForeignExecutionRefused: true, awsCalls: 0 }));
    }
    console.log(JSON.stringify({ mode, acceptedStages: mode === 'resume' ? (realTraining ? 6 : 5) : end, audit, restartBoundary: realTraining ? 'after generation' : 'after evaluation',
      cloudPorts: 'image/version/task observations are doubles', awsCalls: 0, executionAggregateAccepted: mode === 'resume' }));
  } finally { raw.destroy(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
