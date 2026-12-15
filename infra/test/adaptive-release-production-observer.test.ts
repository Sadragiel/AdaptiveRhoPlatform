import test from 'node:test';import assert from 'node:assert/strict';
import {resolveAdaptiveReleaseLaunchBinding} from '../scripts/support/adaptive-release-production-observer.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

const raw=JSON.stringify({schemaVersion:'local-capsule',value:1}),sha256=contentHash(Buffer.from(raw)),
 reference=JSON.stringify({key:`adaptive-launch/v2-local/${sha256.slice(7)}.json`,version:'immutable-version',sha256,bytes:Buffer.byteLength(raw)}),
 launch={reference,capsuleRaw:raw},view:any={context:{completed:{},historicalCompleted:{'launch-binding':{planHash:'sha256:'+'a'.repeat(64)}}}};
test('execution continuation resolves exact version-pinned launch binding after historical completion',async()=>{
 let observed:any;const result=await resolveAdaptiveReleaseLaunchBinding(view,{reference:'UNRESOLVED-BY-DESIGN',capsuleRaw:'UNRESOLVED-BY-DESIGN'},async input=>{observed=input;return launch;},true);
 assert.equal(observed,view);assert.deepEqual(result,launch);
});
test('launch resolution rejects sentinel, missing completion, unversioned and content/key drift',async()=>{
 await assert.rejects(()=>resolveAdaptiveReleaseLaunchBinding(view,{reference:'UNRESOLVED-BY-DESIGN',capsuleRaw:'UNRESOLVED-BY-DESIGN'},undefined,true),/UNRESOLVED|Unexpected token/);
 await assert.rejects(()=>resolveAdaptiveReleaseLaunchBinding({context:{completed:{},historicalCompleted:{}}} as any,launch,async()=>launch,true),/historical launch binding incomplete/);
 for(const changed of [
  {...launch,reference:JSON.stringify({...JSON.parse(reference),version:'null'})},
  {...launch,reference:JSON.stringify({...JSON.parse(reference),sha256:'sha256:'+'0'.repeat(64)})},
  {...launch,reference:JSON.stringify({...JSON.parse(reference),key:'adaptive-launch/v2-local/'+'0'.repeat(64)+'.json'})},
  {...launch,capsuleRaw:raw+' '},
 ])await assert.rejects(()=>resolveAdaptiveReleaseLaunchBinding(view,launch,async()=>changed,true));
});
