import test from 'node:test';
import assert from 'node:assert/strict';
import { ScientificPublicationS3V2 } from '../lib/scientific-publication-s3-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
const hash = 'sha256:' + 'a'.repeat(64);
const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: 's3-test',
  configuration_hash: hash, dependencies: [], task_token: 'secret' });
const prefix = scientificWorkKeyV2('s3-test', hash, 'generation');
const bytes = Buffer.from('{}'), key = `${prefix}/objects/${contentHash(bytes).slice(7)}`;
function fixture() {
  const calls: any[] = [];
  const client: any = { config: { maxAttempts: async () => 1, region: async () => 'us-east-1' },
    send: async (command: any, options: any) => { calls.push({ command, options }); return { VersionId: 'v1' }; } };
  return { client, calls, transport: new ScientificPublicationS3V2(client, 'synthetic-dev-artifacts', body, 'generation') };
}
test('S3 write pins scope, conditional creation, encryption, checksum and abort signal', async () => {
  const f = fixture(), signal = new AbortController().signal;
  assert.equal(await f.transport.putIfAbsent(key, bytes, signal), 'v1');
  const { command, options } = f.calls[0];
  assert.equal(command.input.IfNoneMatch, '*'); assert.equal(command.input.ServerSideEncryption, 'AES256');
  assert.equal(command.input.Key, key); assert.equal(options.abortSignal, signal);
  assert.equal(command.input.ChecksumSHA256, Buffer.from(contentHash(bytes).slice(7), 'hex').toString('base64'));
});
test('S3 denies scope/hash mismatch and retry configuration before sending', async () => {
  for (const mode of ['key', 'hash', 'retry', 'region']) {
    const f = fixture();
    if (mode === 'retry') f.client.config.maxAttempts = async () => 3;
    if (mode === 'region') f.client.config.region = async () => 'eu-central-1';
    await assert.rejects(f.transport.putIfAbsent(mode === 'key' ? 'foreign' : key,
      mode === 'hash' ? Buffer.from('wrong') : bytes, new AbortController().signal));
    assert.equal(f.calls.length, 0);
  }
});
test('uncertain S3 writes and precondition failure propagate without retry or latest read', async () => {
  for (const name of ['TimeoutError', 'PreconditionFailed']) {
    const f = fixture(); let calls = 0;
    f.client.send = async () => { calls++; throw Object.assign(new Error('uncertain'), { name }); };
    await assert.rejects(f.transport.putIfAbsent(key, bytes, new AbortController().signal)); assert.equal(calls, 1);
  }
});
test('S3 reads exact version and rejects version mismatch or truncated streams', async () => {
  for (const mode of ['ok', 'version', 'length']) {
    const f = fixture();
    f.client.send = async (command: any) => {
      assert.equal(command.input.VersionId, 'v1');
      return { VersionId: mode === 'version' ? 'v2' : 'v1', ContentLength: mode === 'length' ? 3 : 2,
        Body: (async function* () { yield bytes; })() };
    };
    const result = f.transport.read(key, 'v1', new AbortController().signal);
    if (mode === 'ok') assert.deepEqual(await result, bytes); else await assert.rejects(result);
  }
});


test('pilot shard writes are scoped and the collector can read both only by exact version', async () => {
  const f=fixture(),signal=new AbortController().signal;
  const campaign='v2-pilot-scope-test',executionBody=JSON.stringify({
    schema_version:'2.0.0',task_class:'execution',experiment_id:campaign,configuration_hash:hash,task_token:'fixture',
    dependencies:(['generation','evaluation','training','selection'] as const).map(stage=>({
      stage,experiment_id:campaign,configuration_hash:hash,key:scientificWorkKeyV2(campaign,hash,stage)+'/manifest.json',
      version_id:'fixture-v1',sha256:hash,
    })),
  });
  const root=scientificWorkKeyV2(campaign,hash,'execution')+'/objects/';
  const [own,other]=[0,1].map(shard=>root+'shard-'+shard+'/'+contentHash(bytes).slice(7));
  const worker=new ScientificPublicationS3V2(f.client,'synthetic-dev-artifacts',executionBody,'execution',0);
  const collector=new ScientificPublicationS3V2(f.client,'synthetic-dev-artifacts',executionBody,'execution','collector');
  assert.equal(await worker.putIfAbsent(own,bytes,signal),'v1');
  await assert.rejects(worker.putIfAbsent(other,bytes,signal),/outside stage/);
  for(const candidate of [own,other])await assert.rejects(collector.putIfAbsent(candidate,bytes,signal),/outside stage/);
  assert.equal(f.calls.length,1);
  f.client.send=async (command:any)=>{
    assert.equal(command.input.VersionId,'fixture-v1');
    return {VersionId:'fixture-v1',ContentLength:bytes.length,Body:(async function*(){yield bytes;})()};
  };
  for(const candidate of [own,other])assert.deepEqual(await collector.read(candidate,'fixture-v1',signal),bytes);
  await assert.rejects(worker.read(other,'fixture-v1',signal),/outside stage/);
  assert.throws(()=>new ScientificPublicationS3V2(f.client,'synthetic-dev-artifacts',body,'generation',0),/invalid pilot/);
});
