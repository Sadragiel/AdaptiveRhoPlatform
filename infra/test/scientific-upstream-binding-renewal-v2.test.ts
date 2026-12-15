import assert from 'node:assert/strict';
import test from 'node:test';
import {PutCommand} from '@aws-sdk/lib-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {upstreamFixture} from './fixtures/scientific-upstream.js';
import {
  applyScientificUpstreamBindingRenewalV2,
  planScientificUpstreamBindingRenewalV2,
  verifyScientificUpstreamBindingRenewalReadbackV2,
} from '../lib/scientific-upstream-binding-renewal-v2.js';

const fixture=()=>{const f=upstreamFixture();return {f,window:{now:2_000_000_000,deadline:2_000_003_600,
  rateId:'aws-public-technical-e2e-20261005-rounded-upper',rateExpiry:2_000_007_200,
  observerAvailableMicroUsd:160000 as const,otherServicesMicroUsd:419000 as const,
  expectedBeforeDigest:contentHash(Buffer.from(JSON.stringify(f.binding)))}};};

test('renews only the exact deadline and rate fields', () => {
  const {f,window}=fixture(), r = planScientificUpstreamBindingRenewalV2(f.profile, f.binding, window);
  assert.deepEqual(r.changedPaths, [
    'dispatcher.observer.observerPlan.rateId',
    'dispatcher.observer.observerPlan.rateValidUntil',
    'dispatcher.observer.availableMicroUsd',
    'launch.deadline',
    'launch.observerPlan.rateId',
    'launch.observerPlan.rateValidUntil',
    'launch.otherServicesMicroUsd',
    'launch.rateExpiry',
    'launch.rateId',
  ]);
  assert.equal(r.after.launch.deadline, window.deadline);
  assert.equal(r.after.launch.rateId, window.rateId);
  assert.equal(r.after.launch.rateExpiry, window.rateExpiry);
  assert.equal(r.after.dispatcher.observer.availableMicroUsd,160000);
  assert.equal(r.after.launch.otherServicesMicroUsd,419000);
  assert.notEqual(r.afterDigest, r.beforeDigest);
  const row = {...f.row, canonical: JSON.stringify(r.after), digest: r.afterDigest};
  assert.deepEqual(verifyScientificUpstreamBindingRenewalReadbackV2(r, row), {verified: true, digest: r.afterDigest});
});

test('rejects an oversized window and any immutable semantic change', () => {
  const {f,window}=fixture();
  assert.throws(() => planScientificUpstreamBindingRenewalV2(f.profile, f.binding, {...window, deadline: window.now + 57601}));
  assert.throws(() => planScientificUpstreamBindingRenewalV2(f.profile, f.binding, {...window, otherServicesMicroUsd:418999 as any}));
  const changed = structuredClone(f.binding);changed.dispatcher.dispatcherArn += '-changed';
  assert.throws(() => planScientificUpstreamBindingRenewalV2(f.profile, changed, window));
});

test('uses one exact conditional put and verifies readback', async () => {
  const {f,window}=fixture(), r = planScientificUpstreamBindingRenewalV2(f.profile, f.binding, window), calls:any[] = [];
  const db:any = {config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async(command:any)=>{calls.push(command);return {};}};
  const item = await applyScientificUpstreamBindingRenewalV2(db, r, new AbortController().signal);
  assert.equal(calls.length, 1);assert(calls[0] instanceof PutCommand);
  assert.equal(calls[0].input.ConditionExpression, '#version = :version AND #state = :state AND profile_hash = :profile AND digest = :before');
  assert(calls[0].input.ExpressionAttributeValues);
  assert.equal(calls[0].input.ExpressionAttributeValues[':before'], r.beforeDigest);
  assert.equal(item.digest, r.afterDigest);
  assert.deepEqual(verifyScientificUpstreamBindingRenewalReadbackV2(r, item), {verified:true,digest:r.afterDigest});
});

test('call-bound guard runs immediately before the conditional routing write',async()=>{
  const {f,window}=fixture(),r=planScientificUpstreamBindingRenewalV2(f.profile,f.binding,window);let sends=0,guards=0;
  const db:any={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async()=>{sends++;return {};}};
  await assert.rejects(()=>applyScientificUpstreamBindingRenewalV2(db,r,new AbortController().signal,()=>{guards++;throw Error('window exhausted');}),/window exhausted/);
  assert.equal(guards,1);assert.equal(sends,0);
});

test('fails closed on altered plan, region, retries and readback', async () => {
  const {f,window}=fixture(), r = planScientificUpstreamBindingRenewalV2(f.profile, f.binding, window), signal = new AbortController().signal;
  const wrongRegion:any={config:{region:async()=> 'eu-west-1',maxAttempts:async()=>1},send:async()=>({})};
  await assert.rejects(() => applyScientificUpstreamBindingRenewalV2(wrongRegion, r, signal));
  const changed = structuredClone(r);changed.after.launch.deadline++;
  const db:any={config:{region:async()=> 'us-east-1',maxAttempts:async()=>1},send:async()=>({})};
  await assert.rejects(() => applyScientificUpstreamBindingRenewalV2(db, changed, signal));
  assert.throws(() => verifyScientificUpstreamBindingRenewalReadbackV2(r, f.row));
});
