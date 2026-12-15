import test from 'node:test';
import assert from 'node:assert/strict';
import {GetCommand, PutCommand, TransactWriteCommand} from '@aws-sdk/lib-dynamodb';
import {instrumentLocalDynamoCost, localDynamoItemBytes} from '../scripts/support/local-dynamo-cost-trace.js';
test('size accounting includes UTF8 names/values, numeric allowance and nested overhead', () => {
  assert.equal(localDynamoItemBytes({pk: 'a', n: 3, yes: true, list: [null]}), 2+1+1+21+3+1+4+3+1+1);
  assert.equal(localDynamoItemBytes({x:'я'}), 3);
  assert.throws(() => localDynamoItemBytes({x: new Date()}));
});
const config = (hostname = '127.0.0.1') => ({endpoint: async () => ({hostname, protocol:'http:', port: 8000}), maxAttempts:async()=>1});
test('diagnostic adapter refuses AWS/HTTPS/default endpoint and retries', async () => {
  for (const c of [config('dynamodb.us-east-1.amazonaws.com'), {}, {...config(),maxAttempts:async()=>2},
    {...config(),endpoint:async()=>({hostname:'127.0.0.1',protocol:'https:',port:8000})}])
    await assert.rejects(instrumentLocalDynamoCost({config:c} as any));
});
test('shadow reads excluded; transaction conditions priced as writes; no row contents in report', async () => {
  const row = {pk:'a',sk:'b',payload:'PRIVATE_SYNTHETIC'}, db = {config:config(),send:async(c:any)=>
    c.constructor.name === 'GetCommand' ? {Item:row} : {}};
  const t = await instrumentLocalDynamoCost(db as any);
  await t.client.send(new GetCommand({TableName:'local',Key:{pk:'a',sk:'b'},ConsistentRead:true}));
  await t.client.send(new TransactWriteCommand({TransactItems:[{ConditionCheck:{TableName:'local',Key:{pk:'a',sk:'b'},ConditionExpression:'attribute_exists(pk)'}}]}));
  const r=t.report();assert.equal(r.workloadCommands,2);assert.equal(r.diagnosticShadowReadsExcluded,1);
  assert.equal(r.readUnits,1);assert.equal(r.writeUnits,2);assert.equal(r.financialPass,false);
  assert(!JSON.stringify(r).includes('PRIVATE_SYNTHETIC'));
});
test('lost/failed write still accounted and error propagated unchanged', async () => {
  const err=Error('lost-ack'),db={config:config(),send:async(c:any)=>{
    if(c.constructor.name==='GetCommand')return {}; throw err;
  }},t=await instrumentLocalDynamoCost(db as any);
  await assert.rejects(t.client.send(new PutCommand({TableName:'local',Item:{pk:'a',sk:'b'}})), e=>e===err);
  assert.equal(t.report().events[0].succeeded,false);assert.equal(t.report().writeUnits,1);
});
