import assert from 'node:assert/strict';
import test from 'node:test';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {DynamoAdaptiveAcceptanceStore} from '../lib/adaptive-acceptance-store.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const campaign='local-test',token='00000000-0000-0000-0000-000000000001',signal=new AbortController().signal;
const canonical=JSON.stringify({schemaVersion:'14B.adaptive-acceptance.1',campaign,token});
test('receipt uses separate key namespace, conditional insertion and strong read',async()=>{
 let row:any;
 const db={config:{maxAttempts:async()=>1},send:async(c:any)=>{
  if(c.input.Item){assert.equal(c.input.ConditionExpression,'attribute_not_exists(pk)');row=c.input.Item;
   assert.equal(row.pk,`ADAPTIVE_ACCEPTANCE#${campaign}#${token}`);assert.equal(row.sk,'RECEIPT');return {};}
  assert.equal(c.input.ConsistentRead,true);return {Item:row};
 }} as unknown as DynamoDBDocumentClient;
 const store=new DynamoAdaptiveAcceptanceStore(db,'local');await store.putOnce(campaign,token,canonical,signal);
 assert.equal(await store.read(campaign,token,signal),canonical);
 row.digest='wrong';await assert.rejects(store.read(campaign,token,signal),/corrupt/);
});
test('receipt input/key mismatch and retries-enabled SDK never write',async()=>{
 let calls=0;const db={config:{maxAttempts:async()=>1},send:async()=>{calls++;return {};}} as unknown as DynamoDBDocumentClient;
 const store=new DynamoAdaptiveAcceptanceStore(db,'local');
 for(const [c,t,value]of [['../escape',token,canonical],[campaign,token+'\n',canonical],[campaign,token,canonical+' '],
  [campaign,token,JSON.stringify({schemaVersion:'other',campaign,token})]])await assert.rejects(store.putOnce(c,t,value,signal));
 assert.equal(calls,0);(db.config as any).maxAttempts=async()=>2;
 await assert.rejects(store.putOnce(campaign,token,canonical,signal),/retries/);assert.equal(calls,0);
});
test('conditional/network failures are not retried by receipt store',async()=>{
 let calls=0;const db={config:{maxAttempts:async()=>1},send:async()=>{calls++;throw Error('lost');}} as unknown as DynamoDBDocumentClient;
 await assert.rejects(new DynamoAdaptiveAcceptanceStore(db,'local').putOnce(campaign,token,canonical,signal),/lost/);assert.equal(calls,1);
});
