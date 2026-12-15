import test from 'node:test';
import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {finalizerInvokeStateV2} from '../lib/scientific-finalizer-invoke-state-v2.js';
const arn='arn:aws:lambda:us-east-1:000000000000:function:finalizer:1';
const state=finalizerInvokeStateV2(arn);
const evaluate=(expression:string,states:any)=>jsonata(expression.slice(2,-2).trim()).evaluate({}, {states});
const context=(redrive?:unknown,retry:unknown=0)=>({Execution:{Id:'execution',...(redrive===undefined?{}:{RedriveCount:redrive})},State:{RetryCount:retry}});
test('task-argument guard admits only initial non-retried AWS context',async()=>{
 for(const c of [context(),context(0)])assert.equal(await evaluate(state.Arguments.FunctionName,{context:c}),arn);
 for(const c of [context(1),context(2),context(-1),context('0'),context(0,1),context(0,'0'),{},
  {Execution:{Id:'execution'},State:{}}])
  await assert.rejects(evaluate(state.Arguments.FunctionName,{context:c,input:{Execution:{RedriveCount:0},State:{RetryCount:0}}}));
});
test('redrive directly at failed invoke still prevents simulated service call',async()=>{
 let calls=0;
 const enter=async(c:any)=>{await evaluate(state.Arguments.FunctionName,{context:c});calls++;throw Error('uncertain service outcome');};
 await assert.rejects(enter(context()),/uncertain/);
 await assert.rejects(enter(context(1)),(e:any)=>e.code==='D3141'&&e.message==='Redrive prohibited');
 assert.equal(calls,1);assert.equal((state as any).Retry,undefined);
 assert.equal(state.Resource,'arn:aws:states:::lambda:invoke');
});
test('qualified result and matching inner hash required; no mutable target allowed',async()=>{
 const input={envelope:{request_hash:'sha256:abc'}},good={ExecutedVersion:'1',Payload:{schema_version:'2.0.0',request_hash:'sha256:abc',outcome:'completed'}};
 assert.deepEqual(JSON.parse(JSON.stringify(await evaluate(state.Output,{input,result:good}))),{completed:true,request_hash:'sha256:abc'});
 for(const result of [{...good,ExecutedVersion:'2'},{...good,Payload:{...good.Payload,request_hash:'other'}}])await assert.rejects(evaluate(state.Output,{input,result}));
 assert.throws(()=>finalizerInvokeStateV2(arn.replace(':1',':latest')));
});
