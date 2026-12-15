import test from 'node:test';import assert from 'node:assert/strict';
import {sealScientificUpstreamRegistryV2,type UpstreamRegistrationPortV2} from '../lib/scientific-upstream-registration-v2.js';
import {upstreamFixture,hash} from './fixtures/scientific-upstream.js';
test('write-once registrar uses exact strong read/conditional write/readback, idempotent same-row resume has no writes',async()=>{
 const f=upstreamFixture(),calls:string[]=[];let row:any;
 const port:UpstreamRegistrationPortV2={get:async input=>{calls.push('get');assert.equal(input.ConsistentRead,true);assert.deepEqual(input.Key,{pk:f.row.pk,sk:'BINDING'});assert.equal(input.TableName,'adaptive-rho-dev-control-metadata');return {Item:row};},
  put:async input=>{calls.push('put');assert.equal(input.ConditionExpression,'attribute_not_exists(#pk)');assert.deepEqual(input.ExpressionAttributeNames,{'#pk':'pk'});assert.deepEqual(input.Item,f.row);row=input.Item;}},signal=new AbortController().signal;
 assert.equal((await sealScientificUpstreamRegistryV2(f.profile,f.binding,port,signal)).status,'CREATED');assert.deepEqual(calls,['get','put','get']);
 calls.length=0;assert.equal((await sealScientificUpstreamRegistryV2(f.profile,f.binding,port,signal)).status,'ALREADY_SEALED');assert.deepEqual(calls,['get']);
});
for(const problem of ['deniedRead','deniedWrite','timeout','conflict','concurrentIdentical','corruptReadback','aborted'])test('registrar handles '+problem+' without overwrite or automatic retry',async()=>{
 const f=upstreamFixture(),calls:string[]=[];let gets=0;const abort=new AbortController();if(problem==='aborted')abort.abort();
 const port:UpstreamRegistrationPortV2={get:async()=>{calls.push('get');gets++;
  if(problem==='deniedRead')throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  if(problem==='conflict'||(gets===2&&problem==='corruptReadback'))return{Item:{...f.row,digest:hash('wrong')}};
  return{Item:gets===2?f.row:undefined};},put:async()=>{calls.push('put');
  if(problem==='deniedWrite')throw Object.assign(Error('denied'),{name:'AccessDeniedException'});
  if(problem==='timeout')throw Object.assign(Error('unknown write result'),{name:'TimeoutError'});
  if(problem==='concurrentIdentical')throw Object.assign(Error('race'),{name:'ConditionalCheckFailedException'});}};
 const run=()=>sealScientificUpstreamRegistryV2(f.profile,f.binding,port,abort.signal);
 if(problem==='concurrentIdentical')assert.equal((await run()).status,'CONCURRENT_IDENTICAL');else await assert.rejects(run());
 const expected=problem==='aborted'?[]:['deniedRead','conflict'].includes(problem)?['get']:['deniedWrite','timeout'].includes(problem)?['get','put']:['get','put','get'];
 assert.deepEqual(calls,expected);
});
