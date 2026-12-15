import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindAdaptiveResultLocator,adaptiveProgressAcknowledgement} from '../lib/adaptive-result-publication.js';
import {collectAdaptiveInboxResult} from '../lib/adaptive-result-discovery.js';
import {fixture,hash} from './fixtures/adaptive-result.js';

async function setup(){
 const f=await fixture(), sha256=hash(f.r),d=f.d;
 return {f,d,sha256,locator:{key:'adaptive/'+d.campaign+'/'+d.epochId+'/results/'+d.token+'/'+sha256.slice(7)+'.json',
  version:'example-version',sha256,bytes:Buffer.byteLength(JSON.stringify(f.r))}};
}
test('scope-binds the final locator and acknowledges its exact version as well as report bytes',async()=>{
 const {locator,d}=await setup(),canonical='{}';
 assert.deepEqual(bindAdaptiveResultLocator(d,locator),locator);
 assert.notEqual(adaptiveProgressAcknowledgement(canonical,locator),adaptiveProgressAcknowledgement(canonical,{...locator,version:'other'}));
 assert.notEqual(adaptiveProgressAcknowledgement(canonical,locator),adaptiveProgressAcknowledgement(canonical));
});
for(const [name,change] of Object.entries({
 version:()=>({version:'null'}),foreign:()=>({key:'adaptive/other/result.json'}),
 bytes:()=>({bytes:5*1048576+1}),versionControl:()=>({version:'x\n'}), extra:()=>({bucket:'foreign'}),
}))test('final publication refuses '+name,async()=>{
 const {d,locator}=await setup();assert.throws(()=>bindAdaptiveResultLocator(d,{...locator,...change()}));
});
test('missing versioned final binding refuses collection before touching S3 or writing',async()=>{
 const {d}=await setup(),dispatch=JSON.stringify(d);
 const state={Campaign:{Starts:[{Token:d.token,TaskStopped:true,Outcome:0,Fence:d.fence,PlanHash:d.planHash}]},Tasks:[{Token:d.token,TaskId:'task'}]};
 const never=async()=>{assert.fail('unexpected operation');};
 await assert.rejects(collectAdaptiveInboxResult({
  sessions:{inspect:async()=>({canonical:JSON.stringify(state)} as any),inspectEffect:async()=>({canonical:dispatch} as any),apply:never},
  inbox:{latest:async()=>({sample:{final:true}} as any)},receipts:{read:never,putOnce:never},
  equation:{sourceHash:hash('v'),verify:never},s3:{send:never} as any,
 },d.campaign,d.token,hash('runtime'),new AbortController().signal),
 (error:any)=>error.code==='CONTROLLER_COLLECT_INBOX');
});
