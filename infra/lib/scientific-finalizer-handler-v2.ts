import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Context } from 'aws-lambda';
import { contentHash } from './cloud-worker-contract.js';
import { receiveFinalizerV2, type FinalizerHostScopeV2 } from './scientific-finalizer-recipient-v2.js';
import { finalizeWithRemoteValidatorV2 } from './scientific-remote-finalization-v2.js';
import { resumeValidatedStageV2 } from './scientific-validator-resume-v2.js';
import { bindValidatorLedgerV2 } from './scientific-validator-runtime-v2.js';
import type { ValidatorInvocationLedgerV2 } from './scientific-validator-ledger-v2.js';
import { parseFinalizerRequestV2 } from './scientific-finalizer-request-v2.js';
import { decodeFinalizerEventV2 } from './scientific-finalizer-envelope-v2.js';

type Initial = Parameters<typeof finalizeWithRemoteValidatorV2>;
export interface FinalizerServicesV2 {
  client: DynamoDBDocumentClient;
  table: string;
  store: Initial[0];
  ledger: Pick<ValidatorInvocationLedgerV2,'claim'|'saveReceipt'|'inspect'>;
  ports: Pick<Initial[5],'pin'|'scopeHash'|'read'|'observe'|'sendSuccess'|'invoke'>;
  // SDK readers must use the same per-invocation deadline signal as validation.
  readForSignal?: (signal: AbortSignal) => Initial[5]['read'];
}

/** Dependency-injected production application. No default AWS credentials,
 * routing, timeout or prices are guessed here. Deployment factory is separate.
 * Never log event, callback tokens, SDK error messages or response payloads. */
export function makeScientificFinalizerHandlerV2(scope: FinalizerHostScopeV2,
  services: FinalizerServicesV2, clock = () => Math.floor(Date.now()/1000)) {
  scope = Object.freeze({...scope});
  const ports = {...services.ports,pin:Object.freeze({...services.ports.pin})};
  return async (event: unknown, context: Pick<Context,'invokedFunctionArn'|'getRemainingTimeInMillis'>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    try {
      const payload = decodeFinalizerEventV2(event);
      const request = parseFinalizerRequestV2(payload);
      const remaining = context.getRemainingTimeInMillis();
      const window = Math.min(remaining-5000,(request.deadline-clock())*1000);
      if (!Number.isFinite(remaining) || remaining <= 5000 || !Number.isSafeInteger(window) || window <= 0)
        throw new Error('insufficient finalizer host time');
      timer = setTimeout(()=>abort.abort(new Error('finalizer deadline')),window);
      await receiveFinalizerV2(services.client,services.table,scope,payload,context.invokedFunctionArn,
        async (accepted,signal) => {
          const ledger = bindValidatorLedgerV2(services.ledger,{...scope,stage:accepted.stage,
            pin:ports.pin,scopeHash:ports.scopeHash,deadline:accepted.validatorDeadline},clock);
          const read = services.readForSignal?.(signal) ?? ports.read;
          const bound = {...ports,...ledger,read,validatorDeadline:accepted.validatorDeadline};
          if (accepted.mode === 'initial')
            return finalizeWithRemoteValidatorV2(services.store,accepted.body,accepted.stage,accepted.proposed,
              accepted.executionArn,bound,signal,clock);
          // No invocation or claim capability is passed into receipt-only recovery.
          return resumeValidatedStageV2(services.store,accepted.body,accepted.stage,accepted.proposed,
            accepted.executionArn,{pin:ports.pin,scopeHash:ports.scopeHash,
              validatorDeadline:accepted.validatorDeadline,readReceipt:ledger.readReceipt,
              read,observe:ports.observe,sendSuccess:ports.sendSuccess},signal,clock);
        },abort.signal,clock);
      abort.signal.throwIfAborted();
      return {schema_version:'2.0.0',request_hash:contentHash(payload),outcome:'completed'};
    } catch {
      throw new Error('scientific finalization failed; inspect durable state before recovery');
    } finally {
      if (timer) clearTimeout(timer);
      abort.abort();
    }
  };
}
