import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SFNClient } from '@aws-sdk/client-sfn';
import { ExecutionCoordinator } from '../lib/execution-coordinator.js';
import { DurableAdmission, BoundedLauncher } from '../lib/durable-execution.js';

// Local stateful doubles; no credentials, SDK clients, or real cloud operations.
function fixture() {
  const id = 'replay-local', hash = `sha256:${'a'.repeat(64)}`;
  const ref = { key: `jobs/execution/${id}/${'a'.repeat(64)}/objects/${'b'.repeat(64)}`,
    sha256: `sha256:${'b'.repeat(64)}`, bytes: 2, versionId: 'local-v1' };
  const row = { configuration_hash: hash, task_token: 'local-token', delivered: false };
  const events: string[] = [];
  let mode: 'ok' | 'uncertain' | 'expired' = 'ok', proof = true, corrupt = false;
  let historyPages: any[] | undefined, historyError: string | undefined, historyCalls = 0;
  const doc = { async send(c: any) {
    if (c.constructor.name === 'UpdateCommand') { events.push('mark'); row.delivered = true; return {}; }
    assert.equal(c.constructor.name, 'GetCommand');
    if (c.input.Key.pk === `CALLBACK#${id}`) return { Item: row };
    if (c.input.Key.sk === 'METADATA') return { Item: {
      execution_arn: `arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-execution-smoke:${id}` } };
    assert.ok(c.input.Key.sk.startsWith('WORK#')); return { Item: { status: 'COMPLETE', result: ref } };
  } } as unknown as DynamoDBDocumentClient;
  const ledger = { async inspect() { return { admission: { work: { configurationHash: hash } } }; },
    async reserve() { throw new Error('replay must not reserve'); } } as unknown as DurableAdmission;
  const launcher = { async launch() { throw new Error('replay must not launch'); } } as unknown as BoundedLauncher;
  const artifacts = { async get(_w: unknown, r: unknown) { events.push('read'); assert.deepEqual(r, ref);
    if (corrupt) throw new Error('artifact integrity mismatch'); return Buffer.from('{}'); },
    async put() { throw new Error('replay must not rewrite'); } };
  const callback = { async complete() { events.push('callback');
    if (mode === 'uncertain') throw new Error('response lost');
    if (mode === 'expired') throw Object.assign(new Error('local'), { name: 'TaskDoesNotExist' }); },
    async heartbeat() { throw new Error('unexpected heartbeat'); }, async fail() { throw new Error('unexpected failure'); } };
  const sfn = { async send(c: any) { assert.equal(c.constructor.name, 'GetExecutionHistoryCommand'); events.push('history');
    historyCalls++;
    if(historyError)throw Object.assign(new Error('synthetic service error'),{name:historyError});
    if(historyPages)return historyPages[Math.min(historyCalls-1,historyPages.length-1)];
    return { events: proof ? [{ taskSucceededEventDetails: { output: JSON.stringify({
      experiment_id: id, configuration_hash: hash, artifact: ref }) } }] : [] }; }
  } as unknown as SFNClient;
  return { id, events, row, setMode(m: typeof mode) { mode = m; }, setProof(p: boolean) { proof = p; },
    ref, hash, setPages(p:any[]){historyPages=p;},setHistoryError(name:string){historyError=name;},historyCalls:()=>historyCalls,
    corrupt() { corrupt = true; }, restart() { return new ExecutionCoordinator(doc, ledger, launcher, artifacts, callback, sfn); } };
}

test('fresh coordinator replays durable success without reservations, artifact writes or launches', async () => {
  const f = fixture(); assert.equal(await f.restart().tick(f.id, 1000), 'complete');
  assert.deepEqual(f.events, ['read', 'callback', 'mark']);
  assert.equal(await f.restart().tick(f.id, 1001), 'complete');
  assert.deepEqual(f.events, ['read', 'callback', 'mark']);
});
test('lost success response recovers after restart using exact workflow history proof', async () => {
  const f = fixture(); f.setMode('uncertain');
  await assert.rejects(f.restart().tick(f.id, 1000), /response lost/); assert.equal(f.row.delivered, false);
  f.setMode('expired'); assert.equal(await f.restart().tick(f.id, 1001), 'complete');
  assert.deepEqual(f.events, ['read', 'callback', 'read', 'callback', 'history', 'mark']);
});
test('expired success token without matching proof stays undelivered', async () => {
  const f = fixture(); f.setMode('expired'); f.setProof(false);
  await assert.rejects(f.restart().tick(f.id, 1000), /not reconciled/);
  assert.equal(f.row.delivered, false); assert.ok(!f.events.includes('mark'));
});
test('corrupt durable result blocks callback and terminal acknowledgement', async () => {
  const f = fixture(); f.corrupt();
  await assert.rejects(f.restart().tick(f.id, 1000), /integrity mismatch/);
  assert.deepEqual(f.events, ['read']); assert.equal(f.row.delivered, false);
});

test('history reconciliation rejects near-matching result identities and versions',async()=>{
  for(const field of ['experiment_id','configuration_hash','key','versionId','sha256','bytes']){
    const f=fixture();f.setMode('expired');
    const value:any={experiment_id:f.id,configuration_hash:f.hash,artifact:{...f.ref}};
    if(field==='experiment_id'||field==='configuration_hash')value[field]='different';
    else value.artifact[field]=field==='bytes'?99:'different';
    f.setPages([{events:[{taskSucceededEventDetails:{output:JSON.stringify(value)}}]}]);
    await assert.rejects(f.restart().tick(f.id,1000),/not reconciled/);assert.equal(f.row.delivered,false);
  }
});

test('history accepts matching proof on later page but not malformed output',async()=>{
  const f=fixture();f.setMode('expired');
  f.setPages([{events:[{taskSucceededEventDetails:{output:'not-json'}}],nextToken:'page2'},
    {events:[{taskSucceededEventDetails:{output:JSON.stringify({experiment_id:f.id,configuration_hash:f.hash,artifact:f.ref})}}]}]);
  assert.equal(await f.restart().tick(f.id,1000),'complete');assert.equal(f.historyCalls(),2);assert.equal(f.row.delivered,true);
});

test('history throttling and access denial preserve undelivered state without retry',async()=>{
  for(const name of ['ThrottlingException','AccessDeniedException']){
    const f=fixture();f.setMode('expired');f.setHistoryError(name);
    await assert.rejects(f.restart().tick(f.id,1000),{name});assert.equal(f.historyCalls(),1);assert.equal(f.row.delivered,false);
    assert.equal(f.events.at(-1),'history');
  }
});

test('unending history is bounded and cannot manufacture successful callback proof',async()=>{
  const f=fixture();f.setMode('expired');f.setPages([{events:[],nextToken:'repeat'}]);
  await assert.rejects(f.restart().tick(f.id,1000),/not reconciled/);assert.equal(f.historyCalls(),100);assert.equal(f.row.delivered,false);
});
