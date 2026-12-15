import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScientificWorkV2, scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { scientificLaunchRequestV2 } from '../lib/scientific-launch-request-v2.js';
import { launchScientificAttemptV2 } from '../lib/scientific-launch-v2.js';
const hash = `sha256:${'a'.repeat(64)}`, id = 'v2-launch';
const work = parseScientificWorkV2(JSON.stringify({ schema_version: '2.0.0', task_class: 'training', experiment_id: id,
  configuration_hash: hash, task_token: 'synthetic-secret', dependencies: ['generation', 'evaluation'].map(stage => ({
    stage, experiment_id: id, configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage as any)}/manifest.json`, version_id: 'v1', sha256: hash })) }), 'training');
const token = '11111111-1111-4111-8111-111111111111';
function fixture() {
  const dispatch: any = { version: '14B.scientific-dispatch.2', cluster: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-scientific-training:1', image_digest: hash,
    code_revision: 'b'.repeat(40), deadline: 200, settings: { key: `${scientificWorkKeyV2(id, hash, 'training')}/settings/${hash.slice(7)}`,
      version_id: 'v1', sha256: hash, bytes: 2 } };
  const host: any = { subnet: 'subnet-12345678', securityGroup: 'sg-12345678', capacityProvider: 'FARGATE' };
  const definition: any = { taskDefinitionArn: dispatch.task_definition, status: 'ACTIVE', cpu: '1024', memory: '2048',
    family: 'adaptive-rho-dev-scientific-training', revision: 1,
    networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'], runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
    taskRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-training-v2',
    executionRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-image-pull-v2',
    volumes: [{ name: 'scientific-scratch' }],
    containerDefinitions: [{ name: 'worker', essential: true, readonlyRootFilesystem: true, user: '65532:65532',
      mountPoints: [{ sourceVolume: 'scientific-scratch', containerPath: '/tmp', readOnly: false }],
      image: `000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hash}`, command: ['--scientific-v2'], stopTimeout: 30,
      linuxParameters: { capabilities: { drop: ['ALL'] }, initProcessEnabled: true },
      logConfiguration: { logDriver: 'awslogs', options: { 'awslogs-group': '/adaptive-rho/dev/scientific-v2/training',
        'awslogs-region': 'us-east-1', 'awslogs-stream-prefix': 'worker', mode: 'non-blocking', 'max-buffer-size': '1m' } } }] };
  return { dispatch, host, definition, build: () => scientificLaunchRequestV2(work, 'attempt-0', token, dispatch, hash, host, definition) };
}
test('request fixes count, identity, tags and network without callback capability', () => {
  const f = fixture(), request = f.build();
  assert.equal(request.count, 1); assert.equal(request.clientToken, token); assert.equal(request.startedBy, token);
  assert.equal(request.enableExecuteCommand, false);
  assert.ok(!JSON.stringify(request).includes('synthetic-secret'));
  assert.equal(request.tags?.find(t => t.key === 'ScientificDispatchHash')?.value, hash);
  f.host.capacityProvider = 'FARGATE_SPOT'; assert.equal(f.build().capacityProviderStrategy?.[0].capacityProvider, 'FARGATE_SPOT');
});
test('execution uses its dedicated command and cannot use the Python entry mode', () => {
  const f = fixture();
  const execution = parseScientificWorkV2(JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id,
    configuration_hash: hash, task_token: 'synthetic', dependencies: ['generation', 'evaluation', 'training', 'selection'].map(stage => ({
      stage, experiment_id: id, configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage as any)}/manifest.json`, version_id: 'v1', sha256: hash })) }), 'execution');
  f.dispatch.settings.key = `${scientificWorkKeyV2(id, hash, 'execution')}/settings/${hash.slice(7)}`;
  f.dispatch.task_definition = 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-scientific-execution:1';
  f.definition.taskDefinitionArn = f.dispatch.task_definition;
  f.definition.taskRoleArn = 'arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-execution-v2';
  f.definition.family = 'adaptive-rho-dev-scientific-execution';
  f.definition.containerDefinitions[0].logConfiguration.options['awslogs-group'] = '/adaptive-rho/dev/scientific-v2/execution';
  const run = () => scientificLaunchRequestV2(execution, 'attempt-0', token, f.dispatch, hash, f.host, f.definition);
  assert.throws(run);
  f.definition.containerDefinitions[0].command = ['--scientific-execution-v2'];
  assert.equal(run().count, 1);
});

test('exact immutable pilot commands are accepted only for their matching stage', () => {
  for (const stage of scientificStagesV2) {
    const f = fixture(), dependencies = scientificStagesV2.slice(0, scientificStagesV2.indexOf(stage));
    const staged = parseScientificWorkV2(JSON.stringify({ schema_version: '2.0.0', task_class: stage, experiment_id: id,
      configuration_hash: hash, task_token: 'synthetic', dependencies: dependencies.map(dependency => ({
        stage: dependency, experiment_id: id, configuration_hash: hash,
        key: `${scientificWorkKeyV2(id, hash, dependency)}/manifest.json`, version_id: 'v1', sha256: hash })) }), stage);
    f.dispatch.task_definition = `arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-scientific-${stage}:1`;
    f.dispatch.settings.key = `${scientificWorkKeyV2(id, hash, stage)}/settings/${hash.slice(7)}`;
    f.definition.taskDefinitionArn = f.dispatch.task_definition;
    f.definition.family = `adaptive-rho-dev-scientific-${stage}`;
    f.definition.taskRoleArn = `arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-${stage}-v2`;
    f.definition.containerDefinitions[0].logConfiguration.options['awslogs-group'] = `/adaptive-rho/dev/scientific-v2/${stage}`;
    f.definition.containerDefinitions[0].command = [stage === 'execution' ? '--pilot-execution-v1' : '--pilot-python-v1'];
    assert.equal(scientificLaunchRequestV2(staged, 'attempt-0', token, f.dispatch, hash, f.host, f.definition, true).count, 1);
    f.definition.containerDefinitions[0].command = [stage === 'execution' ? '--scientific-execution-v2' : '--scientific-v2'];
    assert.throws(() => scientificLaunchRequestV2(staged, 'attempt-0', token, f.dispatch, hash, f.host, f.definition, true), /runtime/);
    assert.equal(scientificLaunchRequestV2(staged, 'attempt-0', token, f.dispatch, hash, f.host, f.definition).count, 1);
    f.definition.containerDefinitions[0].command = [stage === 'execution' ? '--pilot-python-v1' : '--pilot-execution-v1'];
    assert.throws(() => scientificLaunchRequestV2(staged, 'attempt-0', token, f.dispatch, hash, f.host, f.definition));
  }
});

test('pilot command never relaxes exact task identity, revision, roles or runtime platform', () => {
  for (const kind of ['family', 'revision', 'taskRole', 'executionRole', 'compatibility', 'architecture', 'capability', 'logs']) {
    const f = fixture(); f.definition.containerDefinitions[0].command = ['--pilot-python-v1'];
    if (kind === 'family') f.definition.family = 'adaptive-rho-dev-scientific-generation';
    if (kind === 'revision') f.definition.revision = 2;
    if (kind === 'taskRole') f.definition.taskRoleArn += '-changed';
    if (kind === 'executionRole') f.definition.executionRoleArn += '-changed';
    if (kind === 'compatibility') f.definition.requiresCompatibilities.push('EC2');
    if (kind === 'architecture') f.definition.runtimePlatform.cpuArchitecture = 'ARM64';
    if (kind === 'capability') f.definition.containerDefinitions[0].linuxParameters.capabilities.drop = [];
    if (kind === 'logs') f.definition.containerDefinitions[0].logConfiguration.options['awslogs-group'] = '/foreign';
    assert.throws(f.build, /reviewed scientific runtime/);
  }
});

test('log option equality is semantic and remains exact', () => {
  const f = fixture(), options = f.definition.containerDefinitions[0].logConfiguration.options;
  f.definition.containerDefinitions[0].logConfiguration.options = {
    'awslogs-group': options['awslogs-group'], mode: options.mode,
    'max-buffer-size': options['max-buffer-size'], 'awslogs-region': options['awslogs-region'],
    'awslogs-stream-prefix': options['awslogs-stream-prefix']
  };
  assert.equal(f.build().count, 1);
  for (const kind of ['missing', 'extra', 'changed']) {
    const bad = fixture();
    if (kind === 'missing') delete bad.definition.containerDefinitions[0].logConfiguration.options.mode;
    if (kind === 'extra') bad.definition.containerDefinitions[0].logConfiguration.options.foreign = 'value';
    if (kind === 'changed') bad.definition.containerDefinitions[0].logConfiguration.options.mode = 'blocking';
    assert.throws(bad.build, /reviewed scientific runtime/);
  }
});

test('missing, readonly, foreign or host-backed scratch refuses launch', () => {
  for (const kind of ['missing', 'readonly', 'foreign', 'host', 'extra', 'from']) {
    const f = fixture(), c = f.definition.containerDefinitions[0];
    if (kind === 'missing') f.definition.volumes = [];
    if (kind === 'readonly') c.mountPoints[0].readOnly = true;
    if (kind === 'foreign') c.mountPoints[0].containerPath = '/app';
    if (kind === 'host') f.definition.volumes[0].host = { sourcePath: '/root' };
    if (kind === 'extra') f.definition.volumes.push({ name: 'other' });
    if (kind === 'from') c.volumesFrom = [{ sourceContainer: 'other' }];
    assert.throws(f.build, /scratch/);
  }
});

test('unreviewed role, mutable image, larger task, legacy entry or injected environment refuses launch', () => {
  for (const kind of ['role', 'image', 'cpu', 'entry', 'entryPoint', 'env', 'network', 'provider']) {
    const f = fixture(), c = f.definition.containerDefinitions[0];
    if (kind === 'role') f.definition.taskRoleArn = 'administrator';
    if (kind === 'image') c.image = 'image:latest';
    if (kind === 'cpu') f.definition.cpu = '2048';
    if (kind === 'entry') c.command = ['--partition'];
    if (kind === 'entryPoint') c.entryPoint = ['/bin/sh', '-c'];
    if (kind === 'env') c.environment = [{ name: 'SECRET', value: 'injected' }];
    if (kind === 'network') f.host.subnet = 'subnet-12345678\n';
    if (kind === 'provider') f.host.capacityProvider = 'EC2';
    assert.throws(f.build);
  }
});
function launcherFixture() {
  const f = fixture(), effects: string[] = [], attempt = 'attempt-0';
  const body = JSON.stringify({ schema_version: work.schema_version, task_class: work.task_class,
    experiment_id: id, configuration_hash: hash, dependencies: work.dependencies, task_token: work.taskToken });
  const arn = f.dispatch.cluster.replace(':cluster/', ':task/') + '/' + 'f'.repeat(32);
  const snapshot: any = { registration: { configurationHash: hash }, state: { cancelled: false, deadline: 300,
    attempts: [{ id: attempt, stage: 'training', stopped: false, taskArn: null }] } };
  let claimed = false, fail = '';
  const store: any = {
    async inspectDispatch() { return { dispatch: f.dispatch, digest: hash }; },
    async claimLaunch() { effects.push('claim'); if (claimed) throw new Error('duplicate'); claimed = true;
      if (fail === 'claim') throw new Error('lost claim');
      if (fail === 'cancel') snapshot.state.cancelled = true;
      return { dispatchDigest: hash, launchToken: token }; },
    async inspect() { return snapshot; },
    async inspectLaunch() { return { dispatch: f.dispatch, dispatchDigest: hash, launchToken: token, snapshot, owner: snapshot.state.attempts[0] }; },
    async attach() { effects.push('attach'); }
  };
  const ecs: any = { config: { maxAttempts: async () => 1 }, async send(c: any) {
    const name = c.constructor.name; effects.push(name);
    if (name === 'DescribeTaskDefinitionCommand') return { taskDefinition: f.definition };
    if (name === 'RunTaskCommand') {
      if (fail === 'send') throw new Error('secret transport output');
      return { tasks: [{ taskArn: arn }] };
    }
    return { tasks: [{ taskArn: arn, clusterArn: f.dispatch.cluster, taskDefinitionArn: f.dispatch.task_definition,
      startedBy: token, tags: f.build().tags }] };
  } };
  const health = async () => { effects.push('health'); };
  return { effects, ecs, fail: (kind: string) => { fail = kind; },
    run: () => launchScientificAttemptV2(ecs, store, body, 'training', attempt, 'bound-workflow', token,
      f.host, health, new AbortController().signal, () => 100) };
}
test('launch claims before single submission then independently verifies attachment', async () => {
  const f = launcherFixture(); await f.run();
  assert.deepEqual(f.effects, ['DescribeTaskDefinitionCommand', 'health', 'claim', 'health', 'RunTaskCommand', 'DescribeTasksCommand', 'attach']);
  await assert.rejects(f.run(), /duplicate/);
  assert.equal(f.effects.filter(x => x === 'RunTaskCommand').length, 1);
});
test('lost claim, cancellation and uncertain launch never resubmit', async () => {
  for (const kind of ['claim', 'cancel', 'send']) {
    const f = launcherFixture(); f.fail(kind); await assert.rejects(f.run());
    await assert.rejects(f.run(), /duplicate/);
    assert.equal(f.effects.filter(x => x === 'RunTaskCommand').length, kind === 'send' ? 1 : 0);
    assert.ok(!f.effects.includes('attach'));
  }
});
test('SDK automatic retries refuse before any AWS request', async () => {
  const f = launcherFixture(); f.ecs.config.maxAttempts = async () => 3;
  await assert.rejects(f.run(), /retries/); assert.deepEqual(f.effects, []);
});
