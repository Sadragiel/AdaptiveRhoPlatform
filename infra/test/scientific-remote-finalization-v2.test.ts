import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeWithRemoteValidatorV2 } from '../lib/scientific-remote-finalization-v2.js';
import { resumeValidatedStageV2 } from '../lib/scientific-validator-resume-v2.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';

function fixture() {
  const id = 'v2-remote', hash = `sha256:${'a'.repeat(64)}`, calls: string[] = [];
  const artifact = { stage: 'generation' as const, experiment_id: id, configuration_hash: hash,
    key: scientificWorkKeyV2(id, hash, 'generation') + '/manifest.json', version_id: 'one', sha256: hash };
  const body = JSON.stringify({ schema_version: '2.0.0', task_class: 'generation', experiment_id: id,
    configuration_hash: hash, dependencies: [], task_token: 'private-callback' });
  const snapshot: any = { revision: 1, digest: hash, canonical: 'snapshot',
    registration: { campaignId: id, configurationHash: hash }, state: { deadline: 200, cancelled: false,
      attempts: [{ id: 'attempt', stage: 'generation', stopped: true, taskArn: 'task' }] } };
  const store: any = { inspect: async () => structuredClone(snapshot), inspectWorkflow: async () => {},
    completed: async () => { throw new Error('generation has no ancestors'); },
    acceptStageResult: async (_body: any, _stage: any, _attempt: any, _ref: any, acceptance: any) => {
      await acceptance.validate({ stage: 'generation', experiment_id: id, configuration_hash: hash }, new Map());
      calls.push('commit'); }, claimStageCallback: async () => { calls.push('claim'); return artifact; } };
  const ports: any = { pin: { functionArn: 'arn:aws:lambda:us-east-1:000000000000:function:validator:1', codeHash: hash },
    saveValidatorReceipt: async () => {}, claimInvocation: async () => {}, scopeHash: hash, validatorDeadline: 150, read: async () => Buffer.from('{}'),
    observe: async (taskArn: string) => { calls.push('observe'); return { taskArn, lastStatus: 'STOPPED', exitCode: 0 }; },
    sendSuccess: async () => { calls.push('callback'); }, invoke: async (input: any) => {
      calls.push('invoke'); const raw = Buffer.from(input.Payload).toString();
      assert.ok(!raw.includes('private-callback'));
      const r = JSON.parse(raw); const scoped = JSON.parse(Buffer.from(r.contract_base64, 'base64').toString());
      assert.equal(scoped.kind, 'controller-scoped');
      const contract = JSON.parse(Buffer.from(scoped.contract_base64, 'base64').toString());
      assert.deepEqual(contract.refs, [artifact]);
      return { StatusCode: 200, ExecutedVersion: '1', Payload: Buffer.from(JSON.stringify({ schema_version: '2.0.0',
        request_hash: r.request_hash, code_hash: r.code_hash, verdict: 'accepted' })) }; } };
  return { calls, ports, snapshot, resume:(readReceipt:any)=>resumeValidatedStageV2(store,body,'generation',artifact,
    'workflow',{...ports,readReceipt},new AbortController().signal,()=>100),
    run: () => finalizeWithRemoteValidatorV2(store, body, 'generation', artifact,
    'workflow', ports, new AbortController().signal, () => 100) };
}
test('observed stop, remote verdict, commit and callback are strictly ordered', async () => {
  const f = fixture(); await f.run(); assert.deepEqual(f.calls, ['observe', 'invoke', 'commit', 'claim', 'callback']);
});
test('remote uncertainty never commits or sends callback', async () => {
  const f = fixture(); f.ports.invoke = async () => { f.calls.push('invoke'); throw new Error('unknown'); };
  await assert.rejects(f.run(), /unknown/); assert.deepEqual(f.calls, ['observe', 'invoke']);
});
test('state change while validating never commits', async () => {
  const f = fixture(), invoke = f.ports.invoke;
  f.ports.invoke = async (input: any) => { const result = await invoke(input); f.snapshot.revision++; return result; };
  await assert.rejects(f.run(), /snapshot changed/); assert.deepEqual(f.calls, ['observe', 'invoke']);
});
test('validator cannot outlive campaign deadline', async () => {
  const f = fixture(); f.ports.validatorDeadline = 201;
  await assert.rejects(f.run(), /deadline/); assert.deepEqual(f.calls, ['observe']);
});

test('uncertain durable claim never invokes or commits', async () => {
  const f = fixture(); f.ports.claimInvocation = async () => { throw new Error('claim uncertain'); };
  await assert.rejects(f.run(), /claim uncertain/); assert.deepEqual(f.calls, ['observe']);
});

test('claim receives exact invocation pins from coordinator',async()=>{
  const f=fixture(); let binding:any;
  f.ports.claimInvocation=async(value:any)=>{binding=value;};
  await f.run(); assert.equal(binding.campaignId,'v2-remote');
  assert.equal(binding.functionArn,f.ports.pin.functionArn);
  assert.equal(binding.codeHash,f.ports.pin.codeHash); assert.equal(binding.scopeHash,f.ports.scopeHash);
  assert.equal(binding.deadline,150); assert.match(binding.payloadHash,/^sha256:[a-f0-9]{64}$/);
});

test('uncertain receipt write prevents stage commit and callback',async()=>{
  const f=fixture(); f.ports.saveValidatorReceipt=async()=>{throw new Error('receipt uncertain');};
  await assert.rejects(f.run(),/receipt uncertain/); assert.deepEqual(f.calls,['observe','invoke']);
});

test('confirmed durable receipt resumes acceptance without another invoke or claim',async()=>{
  const f=fixture();let saved:any;
  f.ports.saveValidatorReceipt=async(receipt:any)=>{saved=receipt;throw new Error('write ack lost');};
  await assert.rejects(f.run(),/ack lost/); f.calls.length=0;
  await f.resume(async(hash:string)=>{assert.equal(hash,saved.payloadHash);return saved;});
  assert.deepEqual(f.calls,['observe','commit','claim','callback']);
});
test('snapshot change or corrupted receipt prevents resume commit',async()=>{
  for(const kind of ['snapshot','receipt']){
    const f=fixture();let saved:any;
    f.ports.saveValidatorReceipt=async(receipt:any)=>{saved={...receipt};throw new Error('ack lost');};
    await assert.rejects(f.run());f.calls.length=0;
    if(kind==='snapshot')f.snapshot.revision++;else saved.responseHash='sha256:'+'d'.repeat(64);
    await assert.rejects(f.resume(async()=>saved),/receipt/);
    assert.deepEqual(f.calls,['observe']);
  }
});
