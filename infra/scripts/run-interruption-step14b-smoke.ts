import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { InterruptionAws, InterruptionNotReady } from './support/interruption-aws.js';
import { interruptOnce } from './support/interruption-guard.js';
import { interruptionOutcome } from './support/interruption-outcome.js';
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
  const execute = process.argv[2] === '--execute-approved-interruption-smoke';
  const resume = process.argv[2] === '--resume-approved-monitor';
  const inspectOnly = process.argv[2] === '--inspect';
  assert.ok(process.argv.length === 3 && (execute || resume || inspectOnly || process.argv[2] === '--dry-run'));
  const dir = resolve(__dirname, '../../artifacts/step14b/interrupt-packet-20260911');
  const packet = JSON.parse(readFileSync(resolve(dir, 'packet.json'), 'utf8'));
  const input = readFileSync(resolve(dir, 'scientific-input.json'));
  assert.equal(contentHash(input), 'sha256:f78b81386a16e58baa3e21c9de0a58f66c378ac12c7af9fe2e501f98d0afd750');
  assert.deepEqual(packet.work, { experimentId: 'step14b-interrupt-20260911', taskClass: 'execution',
    configurationHash: 'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b' });
  assert.deepEqual(packet.envelope, { version: '14A.1', region: 'us-east-1', environment: 'dev',
    imageDigest: 'sha256:2621aacf8271500190ad427c0bf30f77f61a90226b6dc2f04cbc2fad5c8fc185',
    maxTaskStarts: 3, maxConcurrentTasks: 2, taskDeadlineSeconds: 300, stopGraceSeconds: 60,
    vcpu: 1, memoryGiB: 2, overheadMicroUsd: 100000, maximumMicroUsd: 1000000 });
  assert.equal(packet.baseline_code_revision, '6d7b466af25e52d419254740b9fa75e9983b02d9');
  assert.equal(packet.worker_dll_sha256, 'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18');
  parseScientificBundle(input, packet.work, packet.baseline_code_revision);
  const now = Math.floor(Date.now() / 1000), estimate = estimateEnvelope(packet.envelope, packet.rates, now);
  assert.equal(estimate.reservedMicroUsd, 122680);
  assert.equal(estimate.envelopeHash, packet.estimate.envelopeHash);
  assert.equal(estimate.envelopeHash, '268089583b57a1a370e25b742a5383931a8283e0c682ad9a6fd9e88571a74964');
  const month = new Date(now * 1000).toISOString().slice(0, 7);
  assert.equal(month, '2026-09');
  assert.equal(new Date((now + 900) * 1000).toISOString().slice(0, 7), month);
  console.log(JSON.stringify({ mode: execute ? 'approved-submit' : 'dry-run', experiment: packet.work.experimentId,
    reservedMicroUsd: estimate.reservedMicroUsd, totalStarts: 3, deadlineSeconds: 900 }));
  if (!execute && !resume && !inspectOnly) return;
  const account = process.env.ADAPTIVE_RHO_ACCOUNT_ID;
  assert.ok(account && /^[0-9]{12}$/.test(account));
  const options = { region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } };
  const ddb = new DynamoDBClient(options), s3 = new S3Client(options), sfn = new SFNClient(options), ecs = new ECSClient(options);
  try {
    const definition = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: 'adaptive-rho-dev-worker:5' }));
    const task = definition.taskDefinition;
    assert.equal(task?.status, 'ACTIVE'); assert.equal(task?.revision, 5);
    assert.equal(task?.cpu, '1024'); assert.equal(task?.memory, '2048');
    assert.equal(task?.containerDefinitions?.length, 1);
    assert.equal(task?.containerDefinitions?.[0].image,
      `${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${packet.envelope.imageDigest}`);
    const doc = DynamoDBDocumentClient.from(ddb);
    if (execute) for (const pk of [`ADMISSION#${packet.work.experimentId}`, `EXPERIMENT#${packet.work.experimentId}`]) {
      const row = await doc.send(new GetCommand({ TableName: 'adaptive-rho-dev-control-metadata',
        Key: { pk, sk: pk.startsWith('ADMISSION#') ? 'STATE' : 'METADATA' }, ConsistentRead: true }));
      assert.equal(row.Item, undefined, 'smoke identity already used; inspect, never resubmit');
    }
    const admission: Admission = { work: packet.work, envelope: packet.envelope, rates: packet.rates,
      month, deadline: now + 900, clusterArn: `arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution` };
    if (execute) {
    const result = await submitExecution(admission, input, packet.baseline_code_revision, now,
      new DurableAdmission(doc), new ArtifactTransport(s3, `adaptive-rho-dev-artifacts-${account}-us-east-1`), sfn);
    console.log(JSON.stringify({ submitted: true, experiment: packet.work.experimentId,
      inputSha256: result.input.sha256, deadlineEpochSeconds: admission.deadline }));
    }
    const scope = { experimentId: packet.work.experimentId, configurationHash: packet.work.configurationHash,
      envelopeHash: estimate.envelopeHash, imageDigest: packet.envelope.imageDigest, clusterArn: admission.clusterArn,
      taskDefinitionArn: `arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:5` };
    const clock = () => Math.floor(Date.now()/1000), adapter = new InterruptionAws(scope, doc, ecs, sfn, clock);
    let injectionDone = resume, cleanupRequested = false;
    for (let poll=0; poll<130; poll++) {
      const snapshot = await adapter.monitorSnapshot();
      const outcome = interruptionOutcome({ status:snapshot.workflow.status, starts:snapshot.state.starts,
        active:snapshot.state.active, unattached:snapshot.unattached,tasks:snapshot.tasks,
        injectedTask:Number.isSafeInteger(snapshot.intent?.stop_acknowledged_at)?snapshot.intent.task_arn:undefined });
      console.log(JSON.stringify({ status:snapshot.workflow.status, starts:snapshot.state.starts,
        active:snapshot.state.active, taskStates:snapshot.tasks.map(t=>({partition:t.partition,status:t.status,exit:t.exitCode})),outcome }));
      if(inspectOnly)return;
      if(outcome!=='pending') {
        if(snapshot.workflow.status==='SUCCEEDED') {
          const result=JSON.parse(snapshot.workflow.output);
          assert.equal(result.experiment_id,scope.experimentId);assert.equal(result.configuration_hash,scope.configurationHash);
          const transport=new ArtifactTransport(s3,`adaptive-rho-dev-artifacts-${account}-us-east-1`);
          const aggregate=JSON.parse(Buffer.from(await transport.get(packet.work,result.artifact)).toString());
          assert.equal(aggregate.verified,true);assert.equal(aggregate.discrete_log,'203');
          assert.equal(aggregate.image_digest,scope.imageDigest);assert.equal(aggregate.input_sha256,packet.input_sha256);
          assert.equal(aggregate.partitions.length,2);
          for(let i=0;i<2;i++) {
            const part=JSON.parse(Buffer.from(await transport.get(packet.work,aggregate.partitions[i])).toString());
            assert.equal(part.partition_index,i);assert.equal(part.image_digest,scope.imageDigest);
            assert.equal(part.input_sha256,packet.input_sha256);assert.equal(part.experiment_id,scope.experimentId);
            const rb=Buffer.from(part.files['result.json'].base64,'base64'),mb=Buffer.from(part.files['manifest.json'].base64,'base64');
            assert.equal(contentHash(rb),part.files['result.json'].sha256);assert.equal(contentHash(mb),part.files['manifest.json'].sha256);
            const m=JSON.parse(mb.toString()),r=JSON.parse(rb.toString());
            assert.equal(m.complete,true);assert.equal(m.result_sha256,contentHash(rb));
            assert.equal(m.configuration_hash,scope.configurationHash);assert.equal(m.experiment_id,scope.experimentId);
            assert.equal(r.experiment_id,scope.experimentId);assert.equal(r.configuration_hash,scope.configurationHash);
            if(r.verified)assert.equal(r.discrete_log,'203');
          }
          console.log(JSON.stringify({artifactSha256:result.artifact.sha256,verified:true,discreteLog:'203'}));
        }
        const global=await doc.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',
          Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}));
        assert.equal(global.Item?.active,0);
        console.log(JSON.stringify({terminal:true,outcome,confirmedNoActiveSlots:true}));return;
      }
      if(clock()>=snapshot.state.admission.deadline || (snapshot.workflow.status!=='RUNNING' && snapshot.workflow.status!=='SUCCEEDED')) {
        if(!cleanupRequested){cleanupRequested=true;await adapter.cleanupPass();}
      } else if(!injectionDone && snapshot.workflow.status==='RUNNING' && snapshot.state.starts===2) {
        try {
          const injection=await interruptOnce(scope,adapter,clock);
          injectionDone=true;console.log(JSON.stringify({injection}));
        } catch(e) { if(!(e instanceof InterruptionNotReady))throw e; }
      }
      if(clock()>snapshot.state.admission.deadline+180)throw new Error('Closure not confirmed; read-only reconciliation required');
      await delay(10000);
    }
    throw new Error('Monitor bound reached; no automatic resubmission');
  } finally { ddb.destroy(); s3.destroy(); sfn.destroy(); ecs.destroy(); }
}
main().catch(error => {
  // Never print SDK request bodies, credentials or task tokens; never retry here.
  console.error(JSON.stringify({ failed: true, errorType: error?.name ?? 'UnknownError',
    httpStatus: error?.$metadata?.httpStatusCode, requestId: error?.$metadata?.requestId,
    instruction: 'Inspect durable state before any retry; authorization failures stop cloud operations.' }));
  process.exitCode = 1;
});
