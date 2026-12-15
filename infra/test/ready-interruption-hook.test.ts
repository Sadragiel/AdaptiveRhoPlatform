import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { readyInterruptionHook,parseReadyTestSpec,readyTestSpecHash } from '../lib/ready-interruption-hook.js';
const input=readFileSync('../artifacts/step14b/interrupt-packet-20260911/scientific-input.json');
const b=JSON.parse(input.toString());
const work={experimentId:b.experiment_id,configurationHash:b.configuration_hash,taskClass:'execution' as const};
const spec={version:'ready-interruption-v1' as const,work,inputSha256:contentHash(input),codeRevision:b.code_revision,holdSeconds:120 as const};
const lease={owner:'11111111-1111-4111-8111-111111111111',fence:1};
test('trusted spec rejects unknown fields and pins semantic hash',()=>{
  assert.throws(()=>parseReadyTestSpec({...spec,command:'evil'}));
  assert.throws(()=>parseReadyTestSpec({...spec,holdSeconds:999}));
  assert.equal(readyTestSpecHash(spec),readyTestSpecHash({...spec,work:{...work}}));
});
test('ready hook validates input before write and replacements do not publish',async()=>{
  let calls=0;const readiness={async publish(){calls++;}};
  const hook=readyInterruptionHook(spec,0,readiness,2000,()=>1000,()=>{});
  await assert.rejects(hook(work,lease,new AbortController().signal,Buffer.from('bad')));assert.equal(calls,0);
  await hook(work,{...lease,fence:2},new AbortController().signal,input);assert.equal(calls,0);
  await readyInterruptionHook(spec,1,readiness,2000,()=>1000,()=>{})(work,lease,new AbortController().signal,input);assert.equal(calls,0);
});
test('write failure cannot enter wait; insufficient deadline cannot publish',async()=>{
  let calls=0;const readiness={async publish(){calls++;throw new Error('AccessDenied');}};
  await assert.rejects(readyInterruptionHook(spec,0,readiness,1100,()=>1000)(work,lease,new AbortController().signal,input));assert.equal(calls,0);
  await assert.rejects(readyInterruptionHook(spec,0,readiness,2000,()=>1000)(work,lease,new AbortController().signal,input),/AccessDenied/);assert.equal(calls,1);
});
test('durable readiness precedes event and abort exits without releasing computation',async()=>{
  const abort=new AbortController(), events:string[]=[];
  const hook=readyInterruptionHook(spec,0,{async publish(){events.push('published');}},2000,()=>1000,e=>{
    events.push(String(e.event));if(e.event==='interruption_window_ready')abort.abort();
  });
  await assert.rejects(hook(work,lease,abort.signal,input));
  assert.deepEqual(events,['published','interruption_window_ready','interruption_window_exit']);
});
