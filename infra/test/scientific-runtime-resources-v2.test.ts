import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificRuntimeResourcesV2, scientificRuntimeImagesV2 } from '../lib/scientific-runtime-resources-v2.js';
import { scientificStagesV2, scientificWorkKeyV2, parseScientificWorkV2 } from '../lib/scientific-work-contract-v2.js';
import { scientificLaunchRequestV2 } from '../lib/scientific-launch-request-v2.js';
const account = '000000000000', hash = `sha256:${'a'.repeat(64)}`;
const boundary = { campaign: 'v2-runtime-review', configurationHash: hash,
  codeRevision: '6d7b466af25e52d419254740b9fa75e9983b02d9', assemblyHash: '1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a' };
test('runtime fragment is exactly19 inert resources with no services or launch rights', () => {
  const r = scientificRuntimeResourcesV2(account, boundary), values = Object.values(r);
  assert.equal(values.length, 19);
  assert.equal(values.filter(x => x.Type === 'AWS::IAM::Role').length, 7);
  assert.equal(values.filter(x => x.Type === 'AWS::ECS::TaskDefinition').length, 6);
  assert.equal(values.filter(x => x.Type === 'AWS::Logs::LogGroup').length, 6);
  for (const banned of ['ecs:RunTask', 'iam:PassRole', 'states:StartExecution', 'AWS::ECS::Service', 'AWS::EC2::NatGateway', 'AWS::S3::Bucket'])
    assert.ok(!JSON.stringify(r).includes(banned));
  for (const role of values.filter(x => x.Type === 'AWS::IAM::Role'))
    assert.ok(JSON.stringify(role.Properties.Policies).replace(/\s/g, '').length < 10240);
});
test('each definition matches launch contract, pins published platform digest and scratch', () => {
  const resources = scientificRuntimeResourcesV2(account, boundary);
  for (const [n, stage] of scientificStagesV2.entries()) {
    const id = 'ScientificV2' + stage[0].toUpperCase() + stage.slice(1), p = resources[id + 'Task'].Properties, c = p.ContainerDefinitions[0];
    const image = stage === 'execution' ? scientificRuntimeImagesV2.execution : scientificRuntimeImagesV2.python;
    const body = JSON.stringify({ schema_version: '2.0.0', task_class: stage, experiment_id: boundary.campaign, configuration_hash: hash,
      task_token: 'synthetic', dependencies: scientificStagesV2.slice(0, n).map(s => ({ stage: s, experiment_id: boundary.campaign,
        configuration_hash: hash, key: scientificWorkKeyV2(boundary.campaign, hash, s) + '/manifest.json', version_id: 'v1', sha256: hash })) });
    const work = parseScientificWorkV2(body, stage), arn = `arn:aws:ecs:us-east-1:${account}:task-definition/${p.Family}:1`;
    const definition: any = { taskDefinitionArn: arn, status: 'ACTIVE', cpu: p.Cpu, memory: p.Memory, family: p.Family, revision: 1, networkMode: p.NetworkMode,
      runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' }, requiresCompatibilities: p.RequiresCompatibilities,
      taskRoleArn: `arn:aws:iam::${account}:role/${resources[id + 'Role'].Properties.RoleName}`,
      executionRoleArn: `arn:aws:iam::${account}:role/${resources.ScientificV2ImagePullRole.Properties.RoleName}`,
      volumes: [{ name: 'scientific-scratch' }],
      containerDefinitions: [{ name: c.Name, essential: c.Essential, image: c.Image, command: c.Command, user: c.User,
        readonlyRootFilesystem: c.ReadonlyRootFilesystem, mountPoints: [{ sourceVolume: 'scientific-scratch', containerPath: '/tmp', readOnly: false }],
        stopTimeout: c.StopTimeout, linuxParameters: {capabilities: {drop: ['ALL']}, initProcessEnabled: true},
        logConfiguration: {logDriver: 'awslogs', options: {...c.LogConfiguration.Options,
          'awslogs-group': `/adaptive-rho/dev/scientific-v2/${stage}`}} }] };
    const request = scientificLaunchRequestV2(work, 'attempt0', '11111111-1111-4111-8111-111111111111', {
      version: '14B.scientific-dispatch.2', cluster: `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,
      task_definition: arn, image_digest: image, code_revision: boundary.codeRevision, deadline: 200,
      settings: { key: scientificWorkKeyV2(boundary.campaign, hash, stage) + '/settings/' + hash.slice(7), version_id: 'v1', bytes: 2, sha256: hash } },
      hash, { subnet: 'subnet-12345678', securityGroup: 'sg-12345678', capacityProvider: 'FARGATE' }, definition);
    assert.equal(request.count, 1); assert.ok(c.Image.endsWith('@' + image));
  }
});
test('only execution has campaign/code DP write scope, other stages remain isolated', () => {
  const r = scientificRuntimeResourcesV2(account, boundary);
  for (const stage of scientificStagesV2) {
    const id = 'ScientificV2' + stage[0].toUpperCase() + stage.slice(1);
    const statements = r[id + 'Role'].Properties.Policies[0].PolicyDocument.Statement;
    const dp = statements.filter((s: any) => JSON.stringify(s.Resource).includes('distinguished-points'));
    assert.equal(dp.length, stage === 'execution' ? 1 : 0);
    if (dp.length) assert.deepEqual(dp[0].Action, ['dynamodb:GetItem', 'dynamodb:PutItem']);
  }
  assert.throws(() => scientificRuntimeResourcesV2(account, { ...boundary, assemblyHash: 'b'.repeat(64) }));
});
