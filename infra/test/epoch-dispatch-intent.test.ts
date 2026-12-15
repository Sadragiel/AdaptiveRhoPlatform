import assert from 'node:assert/strict';
import test from 'node:test';
import { epochDispatchIntent } from '../lib/epoch-dispatch-intent.js';
import { epochRunTaskRequest } from '../lib/epoch-run-task-request.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { workKey } from '../lib/cloud-worker-contract.js';
import { fixture } from './epoch-result-fixture.js';

function setup() {
  const e = fixture().expected, p = JSON.parse(e.canonicalPlan);
  const envelope: any = { version: '14A.1', region: 'us-east-1', environment: 'dev', imageDigest: e.imageDigest,
    maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 90, stopGraceSeconds: 30,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100, maximumMicroUsd: 10000 };
  const rates = { id: 'synthetic', validUntilEpochSeconds: 3000, cpuMicroUsdPerSecond: 1, memoryMicroUsdPerGiBSecond: 1, ipv4MicroUsdPerSecond: 1 };
  const a: any = { envelope, rates, deadline: 2000, month: '1970-01', work: { experimentId: 'root', taskClass: 'execution' },
    clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution' };
  const slot = { token: e.launchToken, status: 'RESERVED', reserved_at: 1000, envelope_hash: estimateEnvelope(envelope, rates, 1000).envelopeHash };
  const ref = { key: `${workKey({ experimentId: p.experiment_id, configurationHash: p.configuration_hash, taskClass: 'execution' })}/objects/${e.inputSha256.slice(7)}`,
    sha256: e.inputSha256, bytes: 100, versionId: 'synthetic-v1' };
  const config = { taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:1',
    subnetIds: ['subnet-b', 'subnet-a'], securityGroupId: 'sg-a' };
  return { e, a, slot, ref, config, run: (now = 1000) => epochDispatchIntent(e, ref, a, slot, config, now) };
}
test('dispatch intent is stable across retries and subnet ordering with fixed reservation deadline', () => {
  const f = setup(), first = f.run(); f.config.subnetIds.reverse();
  assert.equal(f.run(1001), first); assert.equal(JSON.parse(first).deadline, 1090);
  assert.equal(JSON.parse(first).count, 1); assert.equal(JSON.parse(first).root_admission_id, 'root');
});
test('invalid scope, task size, input version and stale slot refuse intent', () => {
  const f = setup(); assert.throws(() => f.run(1061)); assert.throws(() => f.run(999));
  f.ref.versionId = 'null'; assert.throws(() => f.run()); f.ref.versionId = 'v1';
  f.a.envelope.vcpu = 2; assert.throws(() => f.run()); f.a.envelope.vcpu = 1;
  f.config.subnetIds = ['subnet-a', 'subnet-a']; assert.throws(() => f.run());
});

test('RunTask request is stable and preserves root and target watchdog tags', () => {
  const f = setup(); f.a.work.configurationHash = 'sha256:' + 'f'.repeat(64);
  const canonical = f.run(), request = epochRunTaskRequest(canonical, f.e, f.ref, f.a, f.slot, f.config, 1000);
  f.config.subnetIds.reverse();
  assert.deepEqual(epochRunTaskRequest(canonical, f.e, f.ref, f.a, f.slot, f.config, 1001), request);
  const tags = Object.fromEntries(request.tags!.map(t => [t.key, t.value]));
  assert.equal(tags.ExperimentId, 'root'); assert.equal(tags.EpochExperimentId, JSON.parse(f.e.canonicalPlan).experiment_id);
  assert.equal(tags.WirePlanHash, f.e.wireHash); assert.equal(tags.ConfigurationHash, f.a.work.configurationHash);
  assert.equal(request.clientToken, f.e.launchToken); assert.equal(request.count, 1);
  assert.equal(request.platformVersion, '1.4.0'); assert.equal(request.enableExecuteCommand, false);
  assert.deepEqual(request.overrides!.containerOverrides![0].command, ['--epoch-v1']);
  assert.equal(request.overrides!.cpu, '1024'); assert.equal(request.overrides!.memory, '2048');
  const env = request.overrides!.containerOverrides![0].environment!;
  assert.equal(env.some(v => /TASK_ARN|METADATA_URI/.test(v.name!)), false);
  assert.equal(env.find(v => v.name === 'ADAPTIVE_RHO_DISPATCH_HASH')!.value, tags.DispatchHash);
});
test('request refuses changed pinned bytes, network, image or elapsed launch window', () => {
  const f = setup(); f.a.work.configurationHash = 'sha256:' + 'f'.repeat(64);
  const canonical = f.run(), run = (now = 1000) => epochRunTaskRequest(canonical, f.e, f.ref, f.a, f.slot, f.config, now);
  assert.throws(() => epochRunTaskRequest(canonical + ' ', f.e, f.ref, f.a, f.slot, f.config, 1000));
  assert.throws(() => run(1061));
  f.config.securityGroupId = 'sg-b'; assert.throws(() => run()); f.config.securityGroupId = 'sg-a';
  f.ref.versionId = 'changed'; assert.throws(() => run()); f.ref.versionId = 'synthetic-v1';
  f.a.envelope.imageDigest = 'sha256:' + 'c'.repeat(64); assert.throws(() => run());
});
