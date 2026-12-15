import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { ValidatorInvocationLedgerV2 } from './scientific-validator-ledger-v2.js';
import type { ValidatorReceiptV2, ValidatorPinV2, ValidatorInvokePortV2 } from './scientific-validator-invocation-v2.js';
import type { ScientificStageV2 } from './scientific-work-contract-v2.js';

/** Construct without credentials/endpoint overrides. No calls on construction.
 * Bound each invocation with caller's abort signal and a fixed transport timeout.
 * Caller must destroy the client on host shutdown. */
export function createValidatorLambdaClientV2() {
  return new LambdaClient({region:'us-east-1',maxAttempts:1,
    requestHandler:{connectionTimeout:3000,requestTimeout:650000}});
}
export function validatorInvokePortV2(client:LambdaClient):ValidatorInvokePortV2['invoke'] {
  return async(input,signal)=>{
    signal.throwIfAborted();
    if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')
      throw new Error('invalid validator SDK scope/retry configuration');
    if(input.InvocationType!=='RequestResponse'||!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(input.FunctionName))
      throw new Error('unqualified validator target');
    return client.send(new InvokeCommand(input),{abortSignal:signal});
  };
}

/** Bind ledger ports once to reviewed campaign/grant/version. Never fund a grant
 * here or accept routing values from worker payload. Used by new finalizer and
 * receipt-only recovery; existing legacy coordinator remains unchanged. */
export function bindValidatorLedgerV2(ledger:Pick<ValidatorInvocationLedgerV2,'claim'|'saveReceipt'|'inspect'>,
  scope:{campaignId:string;stage:ScientificStageV2;configurationHash:string;grantHash:string;
    pin:ValidatorPinV2;scopeHash:string;deadline:number},clock=()=>Math.floor(Date.now()/1000)) {
  scope=structuredClone(scope);let claimedPayload:string|undefined;
  return {
    async claimInvocation(binding:{payloadHash:string;campaignId:string;stage:ScientificStageV2;
      configurationHash:string;functionArn:string;codeHash:string;scopeHash:string;deadline:number}) {
      if(claimedPayload||binding.campaignId!==scope.campaignId||binding.stage!==scope.stage
        ||binding.configurationHash!==scope.configurationHash||binding.functionArn!==scope.pin.functionArn
        ||binding.codeHash!==scope.pin.codeHash||binding.scopeHash!==scope.scopeHash||binding.deadline!==scope.deadline)
        throw new Error('validator ledger binding mismatch or replay');
      // Set before await: uncertain write cannot trigger a second local attempt.
      claimedPayload=binding.payloadHash;
      await ledger.claim({...binding,grantHash:scope.grantHash,now:clock()});
    },
    async saveValidatorReceipt(receipt:ValidatorReceiptV2){
      if(!claimedPayload||receipt.payloadHash!==claimedPayload||receipt.functionArn!==scope.pin.functionArn
        ||receipt.codeHash!==scope.pin.codeHash)throw new Error('receipt outside bound invocation');
      await ledger.saveReceipt(scope.campaignId,scope.stage,scope.grantHash,receipt);
    },
    async readReceipt(payloadHash:string):Promise<ValidatorReceiptV2>{
      const result=await ledger.inspect(scope.campaignId,scope.stage,scope.grantHash,payloadHash);
      if(result.status!=='VERIFIED_RECEIPT'||result.receipt.functionArn!==scope.pin.functionArn
        ||result.receipt.codeHash!==scope.pin.codeHash)throw new Error('verified bound receipt unavailable');
      return result.receipt;
    },
  };
}
