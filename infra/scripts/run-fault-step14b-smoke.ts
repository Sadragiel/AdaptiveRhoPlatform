import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ECSClient, DescribeTaskDefinitionCommand } from '@aws-sdk/client-ecs';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { DurableAdmission, Admission } from '../lib/durable-execution.js';
import { ArtifactTransport } from '../lib/cloud-worker-transports.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { submitExecution } from '../lib/execution-submission.js';

// This is one reviewed smoke, not a general launch CLI. No cloud calls in dry run.
async function main() {
  const execute = process.argv[2] === '--execute-approved-fault-smoke';
  assert.ok(process.argv.length === 3 && (execute || process.argv[2] === '--dry-run'));
  const dir = resolve(__dirname, '../../artifacts/step14b/fault-packet-20260911');
  const packet = JSON.parse(readFileSync(resolve(dir, 'packet.json'), 'utf8'));
  const input = readFileSync(resolve(dir, 'scientific-input.json'));
  assert.equal(contentHash(input), 'sha256:8f5573174413c161f19eb125ed880c41fba0f64c45a1968b1aba75b6ca960e55');
  assert.deepEqual(packet.work, { experimentId: 'step14b-fault-20260911', taskClass: 'execution',
    configurationHash: 'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b' });
  assert.deepEqual(packet.envelope, { version: '14A.1', region: 'us-east-1', environment: 'dev',
    imageDigest: 'sha256:9a8850fe2516e9396e2746973a348212102bdbc7f72305b06513d397e8c9f1e6',
    maxTaskStarts: 2, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000, maximumMicroUsd: 1000000 });
  assert.equal(packet.baseline_code_revision, '6d7b466af25e52d419254740b9fa75e9983b02d9');
  assert.equal(packet.worker_dll_sha256, 'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18');
  parseScientificBundle(input, packet.work, packet.baseline_code_revision);
  const now = Math.floor(Date.now() / 1000), estimate = estimateEnvelope(packet.envelope, packet.rates, now);
  assert.equal(estimate.reservedMicroUsd, 115120);
  assert.equal(estimate.envelopeHash, packet.estimate.envelopeHash);
  assert.equal(estimate.envelopeHash, '903cb25787bb23ed39708e4f1d4a975f04043fef79bdf04242abe2cba7c812b5');
  const month = new Date(now * 1000).toISOString().slice(0, 7);
  assert.equal(month, '2026-09');
  assert.equal(new Date((now + 900) * 1000).toISOString().slice(0, 7), month);
  console.log(JSON.stringify({ mode: execute ? 'approved-submit' : 'dry-run', experiment: packet.work.experimentId,
    reservedMicroUsd: estimate.reservedMicroUsd, totalStarts: 2, deadlineSeconds: 900 }));
  if (!execute) return;
  const account = process.env.ADAPTIVE_RHO_ACCOUNT_ID;
  assert.ok(account && /^[0-9]{12}$/.test(account));
  const options = { region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ddb = new DynamoDBClient(options), s3 = new S3Client(options), sfn = new SFNClient(options), ecs = new ECSClient(options);
  try {
    const definition = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: 'adaptive-rho-dev-worker:4' }));
    const task = definition.taskDefinition;
    assert.equal(task?.status, 'ACTIVE'); assert.equal(task?.revision, 4);
    assert.equal(task?.cpu, '1024'); assert.equal(task?.memory, '2048');
    assert.equal(task?.containerDefinitions?.length, 1);
    assert.equal(task?.containerDefinitions?.[0].image,
      `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${packet.envelope.imageDigest}`);
    const doc = DynamoDBDocumentClient.from(ddb);
    for (const pk of [`ADMISSION#${packet.work.experimentId}`, `EXPERIMENT#${packet.work.experimentId}`]) {
      const row = await doc.send(new GetCommand({ TableName: 'adaptive-rho-dev-control-metadata',
        Key: { pk, sk: pk.startsWith('ADMISSION#') ? 'STATE' : 'METADATA' }, ConsistentRead: true }));
      assert.equal(row.Item, undefined, 'smoke identity already used; inspect, never resubmit');
    }
    const admission: Admission = { work: packet.work, envelope: packet.envelope, rates: packet.rates,
      month, deadline: now + 900, clusterArn: `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution` };
    const result = await submitExecution(admission, input, packet.baseline_code_revision, now,
      new DurableAdmission(doc), new ArtifactTransport(s3, `adaptive-rho-dev-artifacts-${account}-us-east-1`), sfn);
    console.log(JSON.stringify({ submitted: true, experiment: packet.work.experimentId,
      inputSha256: result.input.sha256, deadlineEpochSeconds: admission.deadline }));
  } finally { ddb.destroy(); s3.destroy(); sfn.destroy(); ecs.destroy(); }
}
main().catch(error => {
  // Never print SDK request bodies, credentials or task tokens; never retry here.
  console.error(JSON.stringify({ failed: true, errorType: error?.name ?? 'UnknownError',
    httpStatus: error?.$metadata?.httpStatusCode, requestId: error?.$metadata?.requestId,
    instruction: 'Inspect durable state before any retry; authorization failures stop cloud operations.' }));
  process.exitCode = 1;
});



