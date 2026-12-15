import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyEpochTaskDefinition } from '../lib/epoch-task-definition.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
function fixture() {
  const e = { task_definition: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    image_digest: 'sha256:' + 'a'.repeat(64) };
  const d: any = { taskDefinitionArn: e.task_definition, status: 'ACTIVE', cpu: '1024', memory: '2048',
    networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'],
    taskRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-worker',
    executionRoleArn: 'arn:aws:iam::000000000000:role/adaptive-rho-dev-image',
    runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
    containerDefinitions: [{ name: 'worker', essential: true, readonlyRootFilesystem: true, user: '65532:65532',
      image: 'example.invalid/image@' + e.image_digest, entryPoint: ['node', '/app/worker.cjs'], command: ['--epoch-v1'] }] };
  return { d, e, hash: contentHash(Buffer.from(JSON.stringify(d))) };
}
test('exact reviewed epoch definition passes; legacy entry command refuses', () => {
  const f = fixture(); assert.equal(verifyEpochTaskDefinition(f.d, f.hash, f.e), f.hash);
  f.d.containerDefinitions[0].command = ['--partition'];
  assert.throws(() => verifyEpochTaskDefinition(f.d, contentHash(Buffer.from(JSON.stringify(f.d))), f.e));
});
test('any snapshot drift rejects even otherwise valid definition', () => {
  const f = fixture(); f.d.containerDefinitions[0].environment = [{ name: 'INJECT', value: 'x' }];
  assert.throws(() => verifyEpochTaskDefinition(f.d, f.hash, f.e));
});
test('critical unsafe bounds refuse even with matching snapshot hash', () => {
  for (const change of [(d: any) => d.cpu = '2048', (d: any) => d.containerDefinitions[0].privileged = true,
    (d: any) => d.containerDefinitions[0].restartPolicy = { enabled: true },
    (d: any) => d.taskRoleArn = 'arn:aws:iam::111111111111:role/adaptive-rho-dev-worker']) {
    const f = fixture(); change(f.d);
    assert.throws(() => verifyEpochTaskDefinition(f.d, contentHash(Buffer.from(JSON.stringify(f.d))), f.e));
  }
});
