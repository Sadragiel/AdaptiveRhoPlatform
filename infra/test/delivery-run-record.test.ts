import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,readdir,unlink,rmdir,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DeliveryRunJournal } from '../scripts/support/delivery-run-record.js';
import { DeliveryProbePlan } from '../lib/delivery-probe.js';
const now=1789150000;
const plan:DeliveryProbePlan={version:'14B.delivery.1',experimentId:'step14b-delivery-20260911-local001',
  configurationHash:`sha256:${'a'.repeat(64)}`,imageDigest:`sha256:${'b'.repeat(64)}`,expiresAt:now+3600};
async function isolated(fn:(dir:string)=>Promise<void>){const dir=await mkdtemp(join(tmpdir(),'adaptive-rho-run-journal-'));
  try{await fn(dir);}finally{for(const name of await readdir(dir))await unlink(join(dir,name));await rmdir(dir);}}
test('run journal durable intent survives restart and prevents duplicate submission intent',async()=>isolated(async dir=>{
  const create=()=>new DeliveryRunJournal(dir,plan,`sha256:${'c'.repeat(64)}`,115120);
  const results=await Promise.allSettled(Array.from({length:5},()=>create().createBeforeSubmission(now,820960)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const r=await create().read();assert.equal(r.expected_monthly_reserved_micro_usd,936080);assert.equal(r.deadline,now+900);
  await assert.rejects(create().createBeforeSubmission(now,820960),{code:'EEXIST'});
}));
test('missing or corrupt run journal cannot authorize a resumed run',async()=>isolated(async dir=>{
  const j=new DeliveryRunJournal(dir,plan,`sha256:${'c'.repeat(64)}`,115120);
  await assert.rejects(j.read(),{code:'ENOENT'});await writeFile(j.path,'{',{flag:'wx'});await assert.rejects(j.read());
}));
test('expiry and monthly cap reject before persistent run intent',async()=>isolated(async dir=>{
  const j=new DeliveryRunJournal(dir,plan,`sha256:${'c'.repeat(64)}`,115120);
  await assert.rejects(j.createBeforeSubmission(plan.expiresAt-899,820960));
  await assert.rejects(j.createBeforeSubmission(now,4000000));assert.deepEqual(await readdir(dir),[]);
}));
test('changed immutable packet cannot reuse recorded run intent',async()=>isolated(async dir=>{
  await new DeliveryRunJournal(dir,plan,`sha256:${'c'.repeat(64)}`,115120).createBeforeSubmission(now,820960);
  await assert.rejects(new DeliveryRunJournal(dir,plan,`sha256:${'d'.repeat(64)}`,115120).read());
}));
test('delivery CLI dry-run has no AWS operations and rejects execution flags',async()=>{
  const run=promisify(execFile),script=resolve(__dirname,'../scripts/run-delivery-readonly.ts');
  const options={timeout:15000,maxBuffer:4096,env:{...process.env,AWS_PROFILE:'nonexistent-delivery-test-profile'}};
  const r=await run(process.execPath,['--import','tsx',script,'--dry-run'],options);
  assert.equal(JSON.parse(r.stdout).aws_calls,false);
  for(const flag of ['--execute-approved-delivery','--resume-approved-ready-monitor'])
    await assert.rejects(run(process.execPath,['--import','tsx',script,flag],options));
});
