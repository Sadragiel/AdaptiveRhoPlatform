import { contentHash } from './cloud-worker-contract.js';
import { finalizeScientificStageV2 } from './scientific-finalization-v2.js';
import { buildValidatorContractV2 } from './scientific-validator-contract-v2.js';
import { bindControllerProofV2 } from './scientific-validator-proof-v2.js';
import { prepareValidatorStateCheckV2 } from './scientific-validator-state-v2.js';
import { parseScientificWorkV2, parseStageArtifactV2, type ScientificStageV2, type StageArtifactV2 } from './scientific-work-contract-v2.js';
import type { ValidatorPinV2, ValidatorReceiptV2 } from './scientific-validator-invocation-v2.js';
import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';

type Store = Parameters<typeof finalizeScientificStageV2>[0] & Pick<ScientificCampaignStoreV2,'completed'>;
type Ports = Parameters<typeof finalizeScientificStageV2>[5];

/** Resume ONLY a pre-acceptance failure with a verified durable receipt and an
 * unchanged campaign snapshot. No invoke/claim port exists on this path.
 * Already committed results require callback reconciliation, not this operation.
 * readReceipt must read the exact funded grant/claim using trusted durable store. */
export async function resumeValidatedStageV2(store:Store,body:string,stage:ScientificStageV2,
  proposed:StageArtifactV2,executionArn:string,ports:{pin:ValidatorPinV2;scopeHash:string;validatorDeadline:number;
    readReceipt(payloadHash:string):Promise<ValidatorReceiptV2>;
    read:Ports['acceptance']['read'];observe:Ports['observe'];sendSuccess:Ports['sendSuccess']},
  signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
  const work=parseScientificWorkV2(body,stage);
  const artifact=parseStageArtifactV2(proposed,work.experiment_id,work.configuration_hash,stage);
  const pin={...ports.pin},scopeHash=ports.scopeHash,deadline=ports.validatorDeadline;
  const version=/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/.exec(pin.functionArn)?.[1];
  if(!version||!Number.isSafeInteger(deadline)||deadline<1||typeof ports.readReceipt!=='function')
    throw new Error('invalid resume binding');
  const contract=buildValidatorContractV2(artifact,work.dependencies);
  return finalizeScientificStageV2(store,body,stage,artifact,executionArn,{
    observe:ports.observe,sendSuccess:ports.sendSuccess,acceptance:{validatorHash:pin.codeHash,read:ports.read,
      async validate(manifest,files){
        if(manifest.stage!==stage||manifest.experiment_id!==work.experiment_id||manifest.configuration_hash!==work.configuration_hash)
          throw new Error('resume stage mismatch');
        const fence=await prepareValidatorStateCheckV2(store,artifact,work.dependencies,signal,clock);
        const scoped = bindControllerProofV2(contract, scopeHash, fence, stage === 'execution' ? files : null,
          fence.allowPilotInventory);
        const requestHash=contentHash(scoped);
        const payload=Buffer.from(JSON.stringify({schema_version:'2.0.0',request_hash:requestHash,
          code_hash:pin.codeHash,deadline,contract_base64:Buffer.from(scoped).toString('base64')}));
        const expectedResponse=Buffer.from(JSON.stringify({schema_version:'2.0.0',request_hash:requestHash,
          code_hash:pin.codeHash,verdict:'accepted'}));
        const payloadHash=contentHash(payload),receipt=await ports.readReceipt(payloadHash);
        if(receipt.payloadHash!==payloadHash||receipt.requestHash!==requestHash||receipt.responseHash!==contentHash(expectedResponse)
          ||receipt.functionArn!==pin.functionArn||receipt.codeHash!==pin.codeHash||receipt.executedVersion!==version)
          throw new Error('durable receipt does not match exact current snapshot/request');
        await fence.checkState();
      }}},signal,clock);
}
