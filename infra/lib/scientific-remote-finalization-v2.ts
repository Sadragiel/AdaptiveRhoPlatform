import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { finalizeScientificStageV2 } from './scientific-finalization-v2.js';
import { buildValidatorContractV2 } from './scientific-validator-contract-v2.js';
import { contentHash } from './cloud-worker-contract.js';
import { bindControllerProofV2 } from './scientific-validator-proof-v2.js';
import { prepareValidatorStateCheckV2 } from './scientific-validator-state-v2.js';
import { invokeScientificValidatorV2, type ValidatorPinV2, type ValidatorInvokePortV2, type ValidatorReceiptV2 } from './scientific-validator-invocation-v2.js';
import { parseScientificWorkV2, parseStageArtifactV2, type StageArtifactV2, type ScientificStageV2 } from './scientific-work-contract-v2.js';

type Store = Parameters<typeof finalizeScientificStageV2>[0] & Pick<ScientificCampaignStoreV2, 'completed'>;
type FinalPorts = Parameters<typeof finalizeScientificStageV2>[5];

/** Controller composition. No launch, SDK construction, callback-token forwarding,
 * retry or budget admission. The host MUST durably reserve a validator invocation
 * before entering; an uncertain outcome must not be replayed. Production transport
 * and frozen validator host scope remain separate deployment gates. */
export async function finalizeWithRemoteValidatorV2(store: Store, body: string, stage: ScientificStageV2,
  proposed: StageArtifactV2, executionArn: string,
  ports: { pin: ValidatorPinV2; scopeHash: string; validatorDeadline: number; invoke: ValidatorInvokePortV2['invoke'];
    claimInvocation(binding: { payloadHash: string; campaignId: string; stage: ScientificStageV2;
      configurationHash: string; functionArn: string; codeHash: string; scopeHash: string; deadline: number }): Promise<void>;
    saveValidatorReceipt(receipt: ValidatorReceiptV2): Promise<void>;
    read: FinalPorts['acceptance']['read']; observe: FinalPorts['observe']; sendSuccess: FinalPorts['sendSuccess'] },
  signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000)) {
  const work = parseScientificWorkV2(body, stage);
  if (typeof ports.claimInvocation !== 'function') throw new Error('durable validator claim required');
  if (typeof ports.saveValidatorReceipt !== 'function') throw new Error('durable validator receipt required');
  const artifact = parseStageArtifactV2(proposed, work.experiment_id, work.configuration_hash, stage);
  const pin = { ...ports.pin };
  const scopeHash = ports.scopeHash;
  const contract = buildValidatorContractV2(artifact, work.dependencies);
  let invoked = false;
  return finalizeScientificStageV2(store, body, stage, artifact, executionArn, {
    observe: ports.observe, sendSuccess: ports.sendSuccess,
    acceptance: { validatorHash: pin.codeHash, read: ports.read,
      async validate(manifest, files) {
        // The store verifies proposed manifest hash/files and execution membership
        // before calling this port. Never invoke on a different semantic stage.
        if (manifest.stage !== stage || manifest.experiment_id !== work.experiment_id
          || manifest.configuration_hash !== work.configuration_hash || invoked)
          throw new Error('invalid or repeated remote finalization');
        const fence = await prepareValidatorStateCheckV2(store, artifact, work.dependencies, signal, clock);
        const snapshot = await store.inspect(work.experiment_id);
        if (ports.validatorDeadline > snapshot.state.deadline) throw new Error('validator exceeds campaign deadline');
        const scoped = bindControllerProofV2(contract, scopeHash, fence, stage === 'execution' ? files : null,
          fence.allowPilotInventory);
        invoked = true;
        const receipt = await invokeScientificValidatorV2(scoped, pin, ports.validatorDeadline,
          { async invoke(input, abort) {
            await ports.claimInvocation({ payloadHash: contentHash(input.Payload), campaignId: work.experiment_id,
              stage, configurationHash: work.configuration_hash, functionArn: input.FunctionName,
              codeHash: pin.codeHash, scopeHash, deadline: ports.validatorDeadline });
            abort.throwIfAborted(); await fence.checkState();
            if (clock() >= ports.validatorDeadline) throw new Error('validator deadline expired after claim');
            return ports.invoke(input, abort);
          }, checkState: fence.checkState }, signal, clock);
        await ports.saveValidatorReceipt(receipt);
        await fence.checkState();
      } },
  }, signal, clock);
}
