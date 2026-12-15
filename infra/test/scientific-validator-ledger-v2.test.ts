import test from 'node:test';
import assert from 'node:assert/strict';
import { ValidatorInvocationLedgerV2 } from '../lib/scientific-validator-ledger-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';
const input = { campaignId: 'v2-ledger', stage: 'generation' as const, grantHash: 'sha256:'+'a'.repeat(64),
  configurationHash:'sha256:'+'a'.repeat(64),codeHash:'sha256:'+'c'.repeat(64),scopeHash:'sha256:'+'d'.repeat(64),
  functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',
  payloadHash: 'sha256:'+'b'.repeat(64), now: 100, deadline: 200 };
test('claim transaction requires funded six-slot grant and insert-only stage record', async () => {
  let calls = 0;
  const client: any = { config: { maxAttempts: async () => 1 }, send: async (command: any) => {
    calls++; const items = command.input.TransactItems;
    assert.equal(items.length, 2); assert.equal(items[0].ConditionCheck.Key.sk, 'VALIDATOR_GRANT');
    assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':slots'], 6);
    assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':function'], input.functionArn);
    assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':code'], input.codeHash);
    assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':scope'], input.scopeHash);
    assert.equal(items[0].ConditionCheck.ExpressionAttributeValues[':config'], input.configurationHash);
    assert.equal(items[1].Put.ConditionExpression, 'attribute_not_exists(pk)');
    assert.equal(items[1].Put.Item.outcome, 'UNKNOWN');
    assert.equal(items[1].Put.Item.sk, 'VALIDATOR_INVOCATION#generation');
  } };
  await new ValidatorInvocationLedgerV2(client, 'test-table').claim(input); assert.equal(calls, 1);
});

test('missing pins or unqualified function never reach ledger', async () => {
  let calls=0; const client:any={config:{maxAttempts:async()=>1},send:async()=>{calls++;}};
  for(const override of [{codeHash:'bad'},{scopeHash:'bad'},{configurationHash:'bad'},
    {functionArn:input.functionArn.replace(':1',':latest')}])
    await assert.rejects(new ValidatorInvocationLedgerV2(client,'test-table').claim({...input,...override}));
  assert.equal(calls,0);
});
test('uncertain write propagates exactly once', async () => {
  let calls = 0; const client: any = { config: { maxAttempts: async () => 1 },
    send: async () => { calls++; throw new Error('unknown'); } };
  await assert.rejects(new ValidatorInvocationLedgerV2(client, 'test-table').claim(input), /unknown/);
  assert.equal(calls, 1);
});

test('read-only reconciliation never grants retry for absent or uncertain claim',async()=>{
  for(const row of [undefined,{version:'14B.validator-invocation.1',grant_hash:input.grantHash,
    payload_hash:input.payloadHash,outcome:'UNKNOWN'}]){
    const client:any={send:async(command:any)=>{
      assert.equal(command.constructor.name,'GetCommand');assert.equal(command.input.ConsistentRead,true);
      return {Item:row};}};
    const result=await new ValidatorInvocationLedgerV2(client,'test-table').inspect(input.campaignId,input.stage,input.grantHash,input.payloadHash);
    assert.equal(result.retryAuthorized,false);
    assert.equal(result.status,row?'CLAIMED_OUTCOME_UNKNOWN':'ABSENT');
  }
});

test('receipt write is fenced to original claim and verified receipt is read-only',async()=>{
  const receipt={payloadHash:input.payloadHash,requestHash:input.payloadHash,responseHash:input.payloadHash,
    functionArn:input.functionArn,codeHash:input.codeHash,executedVersion:'1'};
  let row:any;
  const client:any={config:{maxAttempts:async()=>1},send:async(command:any)=>{
    if(command.constructor.name==='GetCommand')return {Item:row};
    const update=command.input.TransactItems[0].Update;
    assert.match(update.ConditionExpression,/attribute_not_exists\(receipt\)/);
    assert.equal(update.ExpressionAttributeValues[':payload'],input.payloadHash);
    row={version:'14B.validator-invocation.1',grant_hash:input.grantHash,payload_hash:input.payloadHash,
      code_hash:input.codeHash,function_arn:input.functionArn,outcome:'VERIFIED',
      receipt:JSON.stringify(receipt),receipt_hash:contentHash(Buffer.from(JSON.stringify(receipt)))};
  }};
  const ledger=new ValidatorInvocationLedgerV2(client,'test-table');
  await ledger.saveReceipt(input.campaignId,input.stage,input.grantHash,receipt);
  const result=await ledger.inspect(input.campaignId,input.stage,input.grantHash,input.payloadHash);
  assert.equal(result.status,'VERIFIED_RECEIPT');assert.equal(result.retryAuthorized,false);
  row.receipt+=' ';
  await assert.rejects(ledger.inspect(input.campaignId,input.stage,input.grantHash,input.payloadHash),/corrupt/);
});
