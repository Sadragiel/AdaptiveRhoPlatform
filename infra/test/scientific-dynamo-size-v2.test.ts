import test from 'node:test';import assert from 'node:assert/strict';
import {scientificDynamoItemBytesUpperV2 as bytes} from '../lib/scientific-dynamo-size-v2.js';
import {dynamoReadHalfUnitsV2,dynamoWriteUnitsV2} from '../lib/scientific-request-volume-v2.js';
test('item sizes count UTF-8 names, raw binary, and scalar values without JSON quotes',()=>{
 assert.equal(bytes({pk:'x',name:'ї',raw:new Uint8Array(3),ok:true,empty:null}),24);
 assert.equal(bytes({n:123}),33);assert.equal(bytes({n:-1.5}),33);
});
test('nested map/list overhead differs from top-level item and shared objects are permitted',()=>{
 assert.equal(bytes({a:{b:'c'},l:[false,null]}),15);
 const shared={s:'x'};assert.equal(bytes({a:shared,b:shared}),14);
 assert.equal(bytes({}),0);
});
test('full attributes can cross billing blocks even when canonical alone fits',()=>{
 const item={pk:'campaign',sk:'STATE',canonical:'x'.repeat(4096),digest:'sha256:'+'a'.repeat(64)};
 const full=bytes(item);assert(full>4096);assert.equal(dynamoReadHalfUnitsV2(full,1,'strong'),4);
 assert.equal(dynamoWriteUnitsV2(full,1,true),10);
});
test('unsupported types, cycles and nonfinite numbers never get guessed sizes',()=>{
 for(const value of [undefined,new Date(),new Set(['a']),Infinity,NaN,1n,()=>0])assert.throws(()=>bytes({a:value}));
 assert.throws(()=>bytes({a:Array(2)}));const cycle:any={};cycle.a=cycle;assert.throws(()=>bytes(cycle));
 let nested:any='x';for(let i=0;i<34;i++)nested={a:nested};assert.throws(()=>bytes(nested));
});
