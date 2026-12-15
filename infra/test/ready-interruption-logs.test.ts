import assert from 'node:assert/strict';
import test from 'node:test';
import { readReadySigterm } from '../scripts/support/ready-interruption-logs.js';
import { readySpecHash } from '../scripts/support/ready-interruption-guard.js';
const arn='arn:aws:ecs:us-east-1:000000000000:task/adaptive-rho-dev-execution/'+ 'a'.repeat(32);
test('bounded log reader follows exact stream pages and finds scoped SIGTERM',async()=>{
  let calls=0;
  const result=await readReadySigterm(async request=>{
    calls++;assert.equal(request.logStreamName,'worker/worker/'+'a'.repeat(32));
    assert.equal(request.startTime,1001000);assert.equal(request.endTime,1110000);assert.equal(request.limit,250);
    if(calls===1)return{events:[],nextForwardToken:'next'};
    assert.equal(request.nextToken,'next');
    return{events:[{timestamp:1002000,message:JSON.stringify({event:'interruption_sigterm_received',spec_sha256:readySpecHash})}]};
  },arn,990,1110,1001,1003);
  assert.equal(result,'sigterm-observed');assert.equal(calls,2);
});
test('log evidence pagination is bounded and missing evidence stays inconclusive',async()=>{
  let calls=0;assert.equal(await readReadySigterm(async()=>({events:[],nextForwardToken:String(++calls)}),arn,990,1110,1001,1003),'inconclusive');
  assert.equal(calls,4);
});
test('invalid log window and access denial stop without further reads',async()=>{
  let calls=0;const read=async()=>{calls++;throw Object.assign(new Error('synthetic'),{name:'AccessDeniedException'});};
  await assert.rejects(readReadySigterm(read,arn,990,1110,1001,1110));assert.equal(calls,0);
  await assert.rejects(readReadySigterm(read,arn,990,1110,1001,1003),{name:'AccessDeniedException'});assert.equal(calls,1);
});
