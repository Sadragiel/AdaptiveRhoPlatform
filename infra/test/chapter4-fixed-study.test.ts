import assert from 'node:assert/strict';
import test from 'node:test';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { SFNClient } from '@aws-sdk/client-sfn';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { fixedStudyIdentity, parseFixedStudyInput, fixedStudyRowsHash, readFixedStudyShard } from '../lib/chapter4-fixed-study.js';
import type { ArtifactReference } from '../lib/cloud-worker-transports.js';
import type { BoundedLauncher, DurableAdmission } from '../lib/durable-execution.js';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { mediumCalibrationBinding } from '../lib/medium-calibration-admission.js';

const image = 'sha256:' + 'a'.repeat(64);
const clusterArn = 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution';
const encoder = (value: unknown) => Buffer.from(JSON.stringify(value));
const ctx = { a:'1', b:'0', cofactor:'4', context_id:'aws-medium-36-000', field_bits:38, full_curve_order:'166146323732',
  generator:{x:'61090080668',y:'88342143401'}, model_mode:'weierstrass', modulus:'166146323731',
  split:'test', subgroup_order:'41536580933', target:{x:'63999258606',y:'26714016407'} };
const fixture = (workers: number) => {
  const id = `v2-medium-b-20261208000001-bits36-workers-${workers}`;
  const data = { schema:'chapter4-cloud-fixed-work-shard.1', condition:0, repeat:0, context:ctx,
    input_sha256:image, seed:'48927223', treatment:`workers-${workers}` };
  const bytes = encoder(data);
  const work = { experimentId:id, taskClass:'execution' as const, configurationHash:contentHash(bytes) };
  return { id, data, bytes, work };
};
const fakeRows = (workers: number, lane: number) => Array.from({ length: 64/workers }, (_, i) => [i*workers+lane,192,[null,0,0,1],[]]);
const shard = (workers: number, lane: number, configHash: string) => {
  const rows = fakeRows(workers,lane);
  return { schema:'chapter4-cloud-fixed-work-shard.1', input_payload_sha256:configHash, context_id:ctx.context_id, paired_seed:'48927223',
    phase:0, lane, work_duration_ns:1000, rss_at_finish_bytes:1000, rows, rows_sha256:fixedStudyRowsHash(rows) };
};

test('fixed study binds requested workers, exact input digest, validated group and unique slots', () => {
  const f = fixture(1);
  assert.deepEqual(fixedStudyIdentity(f.id), { bits:36, workers:1 });
  assert.equal(fixedStudyIdentity(f.id+'\n'), undefined);
  assert.equal(parseFixedStudyInput(f.bytes, f.work).workers, 1);
  assert.throws(() => parseFixedStudyInput(fixture(2).bytes, f.work), /identity/);
  const forged = encoder({ ...f.data, context: { ...ctx, generator: { ...ctx.generator, x:'0' } } });
  assert.throws(() => parseFixedStudyInput(forged, { ...f.work, configurationHash:contentHash(forged) }), /outside/);
  const result = shard(1,0,f.work.configurationHash);
  assert.equal(readFixedStudyShard(encoder(result), f.work, f.bytes, 0).transitions, 12288);
  assert.throws(() => readFixedStudyShard(encoder(result), f.work, f.bytes, 1), /bounds/);
  assert.notEqual(result.rows_sha256, contentHash(encoder(result.rows)), 'missing canonical LF changes the digest');
  result.rows[0][0] = 1;
  result.rows_sha256=fixedStudyRowsHash(result.rows);
  assert.throws(() => readFixedStudyShard(encoder(result), f.work, f.bytes, 0), /inventory/);
  const admission = { work:f.work, clusterArn, month:'2026-12', envelope:{ maxTaskStarts:1,maxConcurrentTasks:1,maximumMicroUsd:100_000 } } as any;
  assert(mediumCalibrationBinding(admission, 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:9', 260));
  admission.envelope.maxConcurrentTasks = 2;
  assert.throws(() => mediumCalibrationBinding(admission, 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:9', 260), /unreviewed/);
});

test('scheduled qualification can reserve a cold-start and ECS stop margin without widening static runs', () => {
  const scheduled = 'v2-medium-s7q-20261201000001-bits36-scheduled121';
  const task = 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:12';
  const admission = { work: { experimentId:scheduled, taskClass:'execution' }, clusterArn, month:'2026-12',
    envelope:{ maxTaskStarts:2,maxConcurrentTasks:2,maximumMicroUsd:100_000,taskDeadlineSeconds:300 } } as any;
  assert(mediumCalibrationBinding(admission, task, 380));
  assert.throws(() => mediumCalibrationBinding(admission, task, 381), /unreviewed/);
  admission.work.experimentId = scheduled.replace('-scheduled121','-static2');
  assert.throws(() => mediumCalibrationBinding(admission, task, 380), /unreviewed/);
});

for (const workers of [1, 2]) test(`fixed study releases all ${workers} worker slots before exact callback`, async () => {
  const f = fixture(workers), events: string[] = [];
  const records = new Map<string, Uint8Array>();
  const ref = (bytes: Uint8Array): ArtifactReference => {
    const sha256 = contentHash(bytes), key = `${workKey(f.work)}/objects/${sha256.slice(7)}`;
    records.set(key,bytes);
    return { key,sha256,bytes:bytes.length,versionId:'v1' };
  };
  const input = ref(f.bytes);
  const results = Array.from({ length:workers }, (_, i) => ref(encoder(shard(workers,i,f.work.configurationHash))));
  const callback = { launch0:'one',launch1:'two',task_token:'synthetic-token',configuration_hash:f.work.configurationHash };
  const metadata = { status:'EXECUTION_QUEUED', configuration_hash:f.work.configurationHash };
  const doc = { async send(command: any) {
    const key = command.input.Key;
    if (command.constructor.name === 'TransactGetCommand') return { Responses:[{ Item:metadata },
      { Item:{ pk:`EXPERIMENT#${f.id}`,sk:`INPUT#${workKey(f.work)}`,schema_version:'1.0.0',
        experiment_id:f.id,task_class:'execution',configuration_hash:f.work.configurationHash,artifact:input } }] };
    if (command.constructor.name === 'TransactWriteCommand') {
      const terminal = command.input.TransactItems.find((entry: any) =>
        entry.Update?.UpdateExpression.includes('reconciliation_settled'));
      if (terminal) {
        assert(closed, 'Cannot skip an admission before ECS capacity is released');
        assert.equal(terminal.Update.ExpressionAttributeValues[':hash'], f.work.configurationHash);
        events.push('settled');
      }
      return {};
    }
    if (command.constructor.name === 'UpdateCommand') return {};
    if (key.pk.startsWith('CALLBACK#')) return { Item:callback };
    if (key.sk.includes('#PARTITION#')) {
      const index = Number(key.sk.at(-1));
      assert(index < workers, 'read crossed requested concurrency');
      return { Item:{ status:'COMPLETE',result:results[index] } };
    }
    return {};
  } } as unknown as DynamoDBDocumentClient;
  let closed = false;
  const ledger = { async inspect() { return { cancelled:false,medium_calibration:{},active:closed?0:workers,starts:workers,
    admission:{ work:f.work,clusterArn,deadline:1000,envelope:{ imageDigest:image } } }; },
    async externallyCancelled() { return false; },
    async slot(_id: string, token: string) { assert(workers === 2 || token === 'one'); return {
      status:closed?'STOPPED':'RESERVED',task_arn:clusterArn.replace(':cluster/',':task/')+'/'+(token==='one'?'a':'b').repeat(32),
    }; } } as unknown as DurableAdmission;
  const coord = new ExecutionCoordinator(doc,ledger,{} as BoundedLauncher,{
    async get(_work, reference) { return records.get(reference.key)!; },
    async put(_work, bytes) {
      const result=JSON.parse(Buffer.from(bytes).toString());
      assert.equal(result.total_transitions,12288); assert.equal(result.partitions.length,workers);
      assert.equal(result.merged_work_sha256,fixedStudyRowsHash(fakeRows(1,0)));
      return ref(bytes);
    },
  }, { async heartbeat(){events.push('heartbeat');},async complete(){events.push('callback');},async fail(){assert.fail();} }, {} as SFNClient);
  assert.equal(await coord.tick(f.id,1),'pending');
  closed=true;
  assert.equal(await coord.tick(f.id,2),'complete');
  assert.deepEqual(events,['heartbeat','callback','settled']);
});
