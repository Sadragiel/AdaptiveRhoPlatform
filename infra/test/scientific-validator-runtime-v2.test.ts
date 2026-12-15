import test from 'node:test';
import assert from 'node:assert/strict';
import { validatorInvokePortV2,bindValidatorLedgerV2 } from '../lib/scientific-validator-runtime-v2.js';
const hash='sha256:'+'a'.repeat(64),arn='arn:aws:lambda:us-east-1:000000000000:function:test:1';
test('SDK adapter sends one synchronous qualified command with abort signal',async()=>{
 const signal=new AbortController().signal;let calls=0;
 const client:any={config:{maxAttempts:async()=>1,region:async()=>'us-east-1'},send:async(cmd:any,opts:any)=>{
   calls++;assert.equal(cmd.constructor.name,'InvokeCommand');assert.equal(opts.abortSignal,signal);
   assert.equal(cmd.input.FunctionName,arn);return {StatusCode:200};}};
 await validatorInvokePortV2(client)({FunctionName:arn,InvocationType:'RequestResponse',Payload:Buffer.from('{}')},signal);
 assert.equal(calls,1);client.config.maxAttempts=async()=>2;
 await assert.rejects(validatorInvokePortV2(client)({FunctionName:arn,InvocationType:'RequestResponse',Payload:Buffer.from('{}')},signal));
 assert.equal(calls,1);
});
test('ledger binding refuses scope changes and replay after uncertain write',async()=>{
 let calls=0;const ledger:any={claim:async()=>{calls++;throw new Error('unknown');}};
 const scope={campaignId:'v2-runtime',stage:'generation' as const,configurationHash:hash,grantHash:hash,
   pin:{functionArn:arn,codeHash:hash},scopeHash:hash,deadline:200};
 const binding={payloadHash:hash,campaignId:scope.campaignId,stage:scope.stage,configurationHash:hash,
   functionArn:arn,codeHash:hash,scopeHash:hash,deadline:200};
 const ports=bindValidatorLedgerV2(ledger,scope,()=>100);
 await assert.rejects(ports.claimInvocation({...binding,deadline:201}));assert.equal(calls,0);
 await assert.rejects(ports.claimInvocation(binding),/unknown/);
 await assert.rejects(ports.claimInvocation(binding),/replay/);assert.equal(calls,1);
});
