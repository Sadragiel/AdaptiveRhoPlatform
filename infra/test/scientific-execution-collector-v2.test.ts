import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectScientificExecutionV2 } from '../lib/scientific-execution-collector-v2.js';
import { encodeExecutionEnvelopeV2 } from '../lib/scientific-execution-envelope-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificStagesV2, scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
const id = 'v2-collector', hash = `sha256:${'a'.repeat(64)}`;
function fixture() {
  const objects = new Map<string, Buffer>(), records: any[] = [], dispatches: any[] = [];
  const owners = [0, 1].map(n => ({ id: `p${n}`, stage: 'execution', stopped: true,
    taskArn: `arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/${String(n).repeat(32)}` }));
  const snapshot: any = { revision: 1, digest: hash, canonical: 'original', registration: { campaignId: id, configurationHash: hash },
    state: { cancelled: false, deadline: 1000, attempts: owners } };
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'execution', experiment_id: id, configuration_hash: hash,
    callback_token_hash: hash, dependencies: scientificStagesV2.slice(0, 4).map(stage => ({ stage, experiment_id: id,
      configuration_hash: hash, key: `${scientificWorkKeyV2(id, hash, stage)}/manifest.json`, version_id: 'v1', sha256: hash })) });
  const outputs = owners.map((o, n) => {
    const settings = Buffer.from(JSON.stringify({ schema_version: '2.0.0', experiment_id: id,
      configuration_hash: hash, partition_index: n, partition_count: 2 }));
    objects.set(`settings${n}`, settings);
    dispatches.push({ inputDigest: hash, dispatch: { settings: { key: `settings${n}`, version_id: 'v1', bytes: settings.length,
      sha256: contentHash(settings) }, image_digest: hash, code_revision: 'a'.repeat(40) } });
    return { result: Buffer.from('{}'), lineage: { schema_version: '2.0.0', stage: 'execution', experiment_id: id,
      configuration_hash: hash, walk_configuration_hash: hash, settings_sha256: contentHash(settings), held_out_sha256: hash,
      context_sha256: hash, policy_sha256: hash, result_sha256: contentHash(Buffer.from('{}')), partition_index: n, partition_count: 2 } };
  });
  const update = () => outputs.forEach((output, n) => {
    const bytes = encodeExecutionEnvelopeV2(output as any, { campaign: id, configurationHash: hash, attempt: owners[n].id, taskArn: owners[n].taskArn });
    objects.set(`report${n}`, bytes); records[n] = { report: { key: `report${n}`, version_id: 'v1', sha256: contentHash(bytes), bytes: bytes.length }, digest: hash, claimDigest: hash };
  }); update();
  let reads = 0, drift = false;
  const counts={campaign:0,dispatch:0,report:0,object:0,observe:0};
  const store: any = { inspect: async () => { reads++;counts.campaign++; return structuredClone(drift && reads > 1 ? { ...snapshot, revision: 2 } : snapshot); },
    inspectDispatch: async (_b: any, _s: any, attempt: string) => {counts.dispatch++;return dispatches[Number(attempt.slice(1))];},
    inspectExecutionReport: async (_b: any, attempt: string) => {counts.report++;return records[Number(attempt.slice(1))];} };
  const ports = { read: async (key: string) => {counts.object++;return objects.get(key)!;}, observe: async (taskArn: string) => {counts.observe++;return { taskArn, lastStatus: 'STOPPED', exitCode: 0 };} };
  const controller = new AbortController();
  const run = () => collectScientificExecutionV2(store, body, ports, controller.signal, () => 100);
  return { run, owners, outputs, records, objects, update, ports, snapshot, controller, counts, drift: () => { drift = true; } };
}

test('one completed collection reads exactly two settings and two reports without publishing',async()=>{
 const f=fixture();await f.run();
 assert.deepEqual(f.counts,{campaign:2,dispatch:2,report:2,object:4,observe:2});
});
test('collector preserves reservation order and binds both durable reports to their dispatch', async () => {
  const f = fixture(), result = await f.run();
  assert.deepEqual(result.members.map(m => m.attempt), ['p0', 'p1']);
  assert.deepEqual(result.members.map(m => m.output.lineage.partition_index), [0, 1]);
  assert.equal(result.campaignRevision, 1);
});
test('running, missing, duplicate, extra and failed task observations prevent collection', async () => {
  for (const kind of ['running', 'missing', 'duplicate', 'extra', 'failed', 'foreign']) {
    const f = fixture();
    if (kind === 'running') f.owners[0].stopped = false;
    if (kind === 'missing') f.owners.pop();
    if (kind === 'duplicate') f.owners[1].taskArn = f.owners[0].taskArn;
    if (kind === 'extra') f.owners.push({ ...f.owners[0], id: 'p2' });
    if (kind === 'failed') f.ports.observe = async taskArn => ({ taskArn, lastStatus: 'STOPPED', exitCode: 1 });
    if (kind === 'foreign') f.ports.observe = async () => ({ taskArn: 'foreign', lastStatus: 'STOPPED', exitCode: 0 });
    await assert.rejects(f.run());
  }
});
test('corrupt bytes, wrong partition and scientific-input mismatch fail closed', async () => {
  for (const kind of ['bytes', 'partition', 'context', 'settings']) {
    const f = fixture();
    if (kind === 'partition') f.outputs[1].lineage.partition_index = 0;
    if (kind === 'context') f.outputs[1].lineage.context_sha256 = `sha256:${'b'.repeat(64)}`;
    f.update();
    if (kind === 'bytes') f.objects.set('report0', Buffer.from('corrupt'));
    if (kind === 'settings') f.objects.set('settings0', Buffer.from('corrupt'));
    await assert.rejects(f.run());
  }
});
test('cancellation, expired campaign and snapshot drift prevent a usable collection', async () => {
  for (const kind of ['cancel', 'expired', 'drift', 'signal']) {
    const f = fixture();
    if (kind === 'cancel') f.snapshot.state.cancelled = true;
    if (kind === 'expired') f.snapshot.state.deadline = 100;
    if (kind === 'drift') f.drift();
    if (kind === 'signal') f.controller.abort();
    await assert.rejects(f.run());
  }
});
