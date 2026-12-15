/** Real two-process computation; ECS/image/version observations remain local doubles. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { scientificAssemblyHashV2, scientificDpStorageScopeV2 } from '../lib/scientific-dp-scope-v2.js';
import { ScientificCampaignStoreV2 } from '../lib/scientific-campaign-store-v2.js';
import { StageArtifactV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { bootstrapScientificWorkerV2 } from '../lib/scientific-worker-bootstrap-v2.js';
import { scientificExecutionPartitionV2 } from '../lib/scientific-execution-partition-v2.js';
import { publishScientificResultV2 } from '../lib/scientific-result-publisher-v2.js';
import { runScientificPythonStageV2 } from '../lib/scientific-python-stage-v2.js';
import { encodeExecutionEnvelopeV2 } from '../lib/scientific-execution-envelope-v2.js';
import { collectScientificExecutionV2 } from '../lib/scientific-execution-collector-v2.js';

export async function executeLocalPartitions(p: { project: string; evidenceRoot: string; endpoint: string; raw: DynamoDBClient;
  doc: DynamoDBDocumentClient; table: string; store: ScientificCampaignStoreV2; refs: StageArtifactV2[];
  objects: Map<string, Uint8Array>; read(key: string, version: string): Promise<Uint8Array>; clock(): number }) {
  const { store, refs, read, clock, project } = p, id = refs[0].experiment_id, hash = refs[0].configuration_hash;
  const image = `sha256:${'a'.repeat(64)}`, revision = 'a'.repeat(40), prefix = scientificWorkKeyV2(id, hash, 'execution');
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id,
    configuration_hash: hash, dependencies: refs.slice(0, 4), task_token: 'local-execution-token' });
  await p.raw.send(new CreateTableCommand({ TableName: 'adaptive-rho-dev-distinguished-points', BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'scope', AttributeType: 'S' }, { AttributeName: 'point', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'scope', KeyType: 'HASH' }, { AttributeName: 'point', KeyType: 'RANGE' }] }));
  const cluster = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
  const members: { attempt: string; taskArn: string }[] = [];
  for (let n = 0; n < 2; n++) {
    const attempt = `fresh-execution-${n}`, taskArn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${String(20 + n).padStart(32, '0')}`;
    await store.reserveInputs(body, 'execution', attempt, read);
    const bytes = Buffer.from(JSON.stringify({ schema_version: '2.0.0', experiment_id: id, configuration_hash: hash,
      partition_index: n, partition_count: 2, walk_count: 64, distinguished_bits: 3, max_segment_steps: 1024, policy: 'multi_criteria' }));
    const key = `${prefix}/settings/${contentHash(bytes).slice(7)}`; p.objects.set(key, bytes);
    await store.bindDispatch(body, 'execution', attempt, { version: '14B.scientific-dispatch.2', cluster,
      task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1', image_digest: image,
      code_revision: revision, deadline: clock() + 60, settings: { key, version_id: 'local-v1', bytes: bytes.length, sha256: contentHash(bytes) } }, read);
    await store.attach(id, attempt, taskArn); members.push({ attempt, taskArn });
  }
  const workerDll = resolve(project, 'src/AdaptiveRho.Worker/bin/Release/net8.0/AdaptiveRho.Worker.dll');
  const handler = scientificExecutionPartitionV2({ dotnetPath: 'C:/Program Files/dotnet/dotnet.exe', workerDll,
    workerDllSha256: contentHash(readFileSync(workerDll)), codeRevision: revision, timeoutSeconds: 60, imageDigest: image }, p.endpoint, id, hash);
  const results: Awaited<ReturnType<typeof handler>>[] = [];
  // Materialization/claims are sequential: campaign CAS protects concurrency.
  // Computation overlaps once each bootstrap has reached the execute callback.
  let firstStarted!: () => void;
  const ready = new Promise<void>(r => { firstStarted = r; });
  const cancellation = new AbortController();
  const run = (n: number) => bootstrapScientificWorkerV2(store, body, 'execution', members[n].attempt,
    { image_digest: image, code_revision: revision, workspaceBase: resolve(project, 'artifacts/step14b'),
      metadataUri: 'http://169.254.170.2/v4/synthetic' }, read, cancellation.signal,
    async (workspace, signal, config) => {
      if (n === 0) firstStarted();
      const result = await handler(workspace, signal, config);
      signal.throwIfAborted();
      // Per-attempt content-addressed handoff while the worker monitor is active.
      // S3/version observations remain doubles; Dynamo transactions are real local.
      const bytes = encodeExecutionEnvelopeV2(result, { campaign: id, configurationHash: hash, ...members[n] });
      const sha256 = contentHash(bytes), key = `${prefix}/objects/${sha256.slice(7)}`;
      assert.ok(!p.objects.has(key)); p.objects.set(key, bytes);
      signal.throwIfAborted();
      await store.recordExecutionReport(body, members[n].attempt, members[n].taskArn,
        { key, version_id: 'local-v1', sha256, bytes: bytes.length });
      return undefined; // Coordinator must not receive process-local result objects.
    }, clock,
    async url => { const container = { Name: 'worker', DockerId: 'synthetic', Type: 'NORMAL', ImageID: image, KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
      return url.endsWith('/task') ? { Cluster: cluster, TaskARN: members[n].taskArn, Family: 'adaptive-rho-dev-worker', Revision: '1',
        LaunchType: 'FARGATE', KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] } : container; });
  const first = run(0);
  await Promise.race([ready, first.then(() => {}, e => { throw e; })]);
  const children = [first, run(1)];
  try { await Promise.all(children); }
  catch (error) { cancellation.abort(); await Promise.allSettled(children); throw error; }
  for (const member of members) {
    await store.releaseStopped(id, member.attempt, { taskArn: member.taskArn, lastStatus: 'STOPPED' });
  }
  const collected = await collectScientificExecutionV2(store, body, { read,
    // ECS observations remain local doubles, AFTER actual subprocess joins.
    async observe(taskArn) { assert.ok(members.some(m => m.taskArn === taskArn));
      return { taskArn, lastStatus: 'STOPPED', exitCode: 0 }; } }, cancellation.signal, clock);
  const receipts = collected.members.map(({ attempt, taskArn, inputDigest, claimDigest }) => ({ attempt, taskArn, inputDigest, claimDigest }));
  results.push(...collected.members.map(m => m.output));
  console.log(JSON.stringify({ executionReportHandoff: true, insertOnlyReports: results.length,
    coordinatorReadAfterStopped: true, processLocalResultsReused: false, awsCalls: 0 }));
  const bundles = results.map(r => JSON.parse(Buffer.from(r.result).toString('utf8')));
  const solver = bundles.map(b => JSON.parse(Buffer.from(b.files['result.json'].base64, 'base64').toString('utf8')));
  assert.ok(solver.some(s => s.verified === true));
  const generation = JSON.parse(Buffer.from(await read(refs[0].key, refs[0].version_id)).toString('utf8'));
  const contextRef = generation.files.find((f: any) => f.sha256 === results[0].lineage.context_sha256); assert.ok(contextRef);
  const context = await read(contextRef.key, contextRef.version_id);
  // Emulator-only scan proves TypeScript IAM scope derivation matches real C#
  // writes, not a hand-constructed fixture. Never grant Scan to cloud workers.
  assert.match(p.endpoint, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  const contextDoc = JSON.parse(Buffer.from(context).toString('utf8'));
  const storageScope = scientificDpStorageScopeV2({ campaign: id, configurationHash: hash,
    codeRevision: revision, assemblyHash: await scientificAssemblyHashV2(workerDll) }, contextDoc,
    { configuration_hash: solver[0].configuration_hash, walk_configuration: contextDoc });
  const rows = await p.doc.send(new ScanCommand({ TableName: 'adaptive-rho-dev-distinguished-points',
    ConsistentRead: true, Limit: 10000 }));
  assert.ok(!rows.LastEvaluatedKey && rows.Items?.length);
  assert.ok(rows.Items.every(row => row.scope === storageScope));
  console.log(JSON.stringify({ realCSharpDpScopeParity: true, rows: rows.Items.length, awsCalls: 0 }));
  const check = `import sys,json;sys.path.insert(0,sys.argv[1]);from adaptive_rho.spectral.evaluator import CurveContext,multiply
c=json.loads(sys.argv[2]);rs=json.loads(sys.argv[3]);g=CurveContext.from_document(c)
assert c['split']=='test' and 2<=g.q<=4096 and 2<=g.p<=4096
for r in rs:
 assert r['context_id']==c['context_id']
 if r['verified']:
  x=int(r['discrete_log']);assert 0<=x<g.q and multiply(g.generator,x,g.p,g.a)==(int(c['target']['x']),int(c['target']['y']))
assert any(r['verified'] for r in rs)`;
  execFileSync(resolve(project, '.venv/Scripts/python.exe'), ['-I', '-c', check, resolve(project, 'python'), Buffer.from(context).toString('utf8'), JSON.stringify(solver)],
    { timeout: 30000, maxBuffer: 65536, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
  const files = results.flatMap((r, n) => [{ path: `partition-${n}.json`, bytes: Buffer.from(r.result) },
    { path: `partition-${n}-lineage.json`, bytes: Buffer.from(JSON.stringify(r.lineage)) }]);
  files.push({ path: 'execution-attempts.json', bytes: Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage: 'execution', experiment_id: id, configuration_hash: hash, members: receipts })) },
    { path: 'manifest.json', bytes: Buffer.from(JSON.stringify({ schema_version: '2.0.0', kind: 'local-two-process-smoke', partition_count: 2 })) },
    { path: 'result.json', bytes: Buffer.from(JSON.stringify({ schema_version: '2.0.0', verified: true, experiment_id: id,
      configuration_hash: hash, walk_configuration_hash: results[0].lineage.walk_configuration_hash, solver_results: solver, aws_executed: false })) });
  const frozen = await store.inspect(id);
  const published = new Set<string>();
  const artifact = await publishScientificResultV2(body, 'execution', image, files, { read,
    async putIfAbsent(key, bytes) { assert.ok(!published.has(key)); published.add(key); p.objects.set(key, Buffer.from(bytes)); return 'local-v1'; },
    async guard() { assert.equal((await store.inspect(id)).digest, frozen.digest); } }, new AbortController().signal);
  await store.acceptExecutionAggregate(body, artifact, { read, validatorHash: contentHash(Buffer.from(check)),
    async validate(_m, actual) { assert.equal(actual.size, files.length); for (const f of files) assert.equal(contentHash(actual.get(f.path)!), contentHash(f.bytes)); } });
  assert.deepEqual(await store.completed(id, 'execution'), artifact);
  for (const f of files) writeFileSync(resolve(p.evidenceRoot, f.path), f.bytes, { flag: 'wx' });
  writeFileSync(resolve(p.evidenceRoot, 'fresh-execution-reference.json'), JSON.stringify(artifact), { flag: 'wx' });
  console.log(JSON.stringify({ freshExecution: true, partitions: 2, mathematicalEquationVerified: true, accepted: true,
    solver: solver.map(s => ({ verified: s.verified, discrete_log: s.discrete_log })), awsCalls: 0,
    note: 'real local subprocesses and DP database; not adaptive-scale, failure or cloud acceptance' }));
  const reductionBody = JSON.stringify({ schema_version: '2.0.0', task_class: 'reduction', experiment_id: id,
    configuration_hash: hash, dependencies: [...refs.slice(0, 4), artifact], task_token: 'local-reduction-token' });
  const reductionAttempt = 'fresh-reduction', reductionArn = `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${'30'.padStart(32, '0')}`;
  await store.reserveInputs(reductionBody, 'reduction', reductionAttempt, read);
  const reductionSettings = Buffer.from(JSON.stringify({ schema_version: '2.0.0', experiment_id: id,
    configuration_hash: hash, kind: 'local-two-process-smoke' }));
  const reductionKey = `${scientificWorkKeyV2(id, hash, 'reduction')}/settings/${contentHash(reductionSettings).slice(7)}`;
  p.objects.set(reductionKey, reductionSettings);
  await store.bindDispatch(reductionBody, 'reduction', reductionAttempt, { version: '14B.scientific-dispatch.2', cluster,
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1', image_digest: image,
    code_revision: revision, deadline: clock() + 60, settings: { key: reductionKey, version_id: 'local-v1',
      bytes: reductionSettings.length, sha256: contentHash(reductionSettings) } }, read);
  await store.attach(id, reductionAttempt, reductionArn);
  const reduced = await runScientificPythonStageV2(store, reductionBody, 'reduction', reductionAttempt,
    { image_digest: image, code_revision: revision, workspaceBase: resolve(project, 'artifacts/step14b'), metadataUri: 'http://169.254.170.2/v4/synthetic' },
    { python: resolve(project, '.venv/Scripts/python.exe'), pythonSource: resolve(project, 'python'), timeoutMilliseconds: 30000 },
    { read, async putIfAbsent(key, bytes) { assert.ok(!published.has(key)); published.add(key); p.objects.set(key, Buffer.from(bytes)); return 'local-v1'; } },
    new AbortController().signal, clock, async url => {
      const container = { Name: 'worker', DockerId: 'synthetic', Type: 'NORMAL', ImageID: image, KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING' };
      return url.endsWith('/task') ? { Cluster: cluster, TaskARN: reductionArn, Family: 'adaptive-rho-dev-worker', Revision: '1',
        LaunchType: 'FARGATE', KnownStatus: 'RUNNING', DesiredStatus: 'RUNNING', Limits: { CPU: 1, Memory: 2048 }, Containers: [container] } : container;
    });
  await store.releaseStopped(id, reductionAttempt, { taskArn: reductionArn, lastStatus: 'STOPPED' });
  await store.acceptStageResult(reductionBody, 'reduction', reductionAttempt, reduced.artifact, { read,
    validatorHash: contentHash(readFileSync(resolve(project, 'python/adaptive_rho/scientific_reduction_worker_v2.py'))),
    async validate(_m, actual) {
      for (const f of reduced.output.files) assert.equal(contentHash(actual.get(f.path)!), f.sha256);
      const report = JSON.parse(Buffer.from(actual.get('result.json')!).toString('utf8'));
      assert.deepEqual(report.solver_result.solver_results, solver);
      assert.equal(report.solver_equation_verified, true); assert.equal(report.aws_executed, false); assert.equal(report.billing_usd, null);
    } });
  assert.deepEqual(await store.completed(id, 'reduction'), reduced.artifact);
  assert.equal((await store.inspect(id)).state.attempts.length, 7);
  assert.ok((await store.inspect(id)).state.attempts.every(a => a.stopped));
  writeFileSync(resolve(p.evidenceRoot, 'fresh-reduction-reference.json'), JSON.stringify(reduced.artifact), { flag: 'wx' });
  console.log(JSON.stringify({ freshReduction: true, directory: reduced.output.directory, accepted: true, completedStages: 6,
    attempts: 7, allStopped: true, awsCalls: 0 }));
  return artifact;
}
