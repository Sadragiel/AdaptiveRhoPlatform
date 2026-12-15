import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,readdir,unlink,rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeliveryRunJournal } from '../scripts/support/delivery-run-record.js';
import { submitDeliveryOnce,DeliveryLaunchEvidence } from '../scripts/support/delivery-submit.js';
import { DeliveryProbePlan,probePlanHash } from '../lib/delivery-probe.js';
const now=1789150000,packetHash=`sha256:${'c'.repeat(64)}`;
const plan:DeliveryProbePlan={version:'14B.delivery.1',experimentId:'step14b-delivery-20260911-local001',
  configurationHash:`sha256:${'a'.repeat(64)}`,imageDigest:`sha256:${'b'.repeat(64)}`,expiresAt:now+3600};
const approval={planHash:probePlanHash(plan),packetHash,maximumReservedMicroUsd:115120,
  maximumMonthlySpendMicroUsd:15000000,expiresAt:now+1800};
const gate=():DeliveryLaunchEvidence=>({observedAt:now,identityUnused:true,helperVerified:true,globalActive:0,
  queueIdle:true,alarmsHealthy:true,watchdogAt:now,monthlyReservedMicroUsd:820960,
  actualMicroUsd:100000,forecastMicroUsd:200000,budgetLimitMicroUsd:20000000,rateValidUntil:now+10000});
async function isolated(fn:(j:DeliveryRunJournal,dir:string)=>Promise<void>){const dir=await mkdtemp(join(tmpdir(),'adaptive-rho-submit-'));
  try{await fn(new DeliveryRunJournal(dir,plan,packetHash,115120),dir);}finally{for(const n of await readdir(dir))await unlink(join(dir,n));await rmdir(dir);}}
test('approved delivery submission persists intent before exactly one submission',async()=>isolated(async j=>{
  let calls=0;const submit=async()=>{calls++;assert.equal((await j.read()).deadline,now+900);};
  await submitDeliveryOnce(plan,packetHash,115120,j,approval,async()=>gate(),submit,()=>now);
  await assert.rejects(submitDeliveryOnce(plan,packetHash,115120,j,approval,async()=>gate(),submit,()=>now),{code:'EEXIST'});
  assert.equal(calls,1);
}));
test('lost submission response keeps intent and prevents subsequent submission',async()=>isolated(async j=>{
  await assert.rejects(submitDeliveryOnce(plan,packetHash,115120,j,approval,async()=>gate(),async()=>{throw new Error('lost');},()=>now),/lost/);
  assert.equal((await j.read()).expected_monthly_reserved_micro_usd,936080);
}));
test('stale health, budget pressure, used identity and non-idle resources refuse before intent',async()=>isolated(async(j,dir)=>{
  const variants:Partial<DeliveryLaunchEvidence>[]=[{observedAt:now-31},{watchdogAt:now-91},{actualMicroUsd:14999999},
    {forecastMicroUsd:14999999},{monthlyReservedMicroUsd:3999999},{identityUnused:false},{helperVerified:false},
    {globalActive:1},{queueIdle:false},{alarmsHealthy:false},{rateValidUntil:now+899},{budgetLimitMicroUsd:30000000}];
  for(const v of variants)await assert.rejects(submitDeliveryOnce(plan,packetHash,115120,j,approval,
    async()=>({...gate(),...v}),async()=>{assert.fail('submission forbidden');},()=>now));
  assert.deepEqual(await readdir(dir),[]);
}));
test('unapproved plan or expired launch window cannot reach preflight',async()=>isolated(async j=>{
  const preflight=async()=>{assert.fail('preflight forbidden');return gate();};
  await assert.rejects(submitDeliveryOnce(plan,packetHash,115120,j,{...approval,planHash:'wrong'},preflight,async()=>{},()=>now));
  await assert.rejects(submitDeliveryOnce(plan,packetHash,115120,j,approval,preflight,async()=>{},()=>now+3000));
}));
