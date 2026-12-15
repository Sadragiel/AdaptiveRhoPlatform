import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { contentHash } from './cloud-worker-contract.js';
import { parseFinalizerRequestV2 } from './scientific-finalizer-request-v2.js';

/** Port for the pre-reserving caller. Use a local CLI or explicitly account for
 * caller waiting cost. No Event/asynchronous invocation and no SDK retries. */
export function finalizerInvokePortV2(client: LambdaClient) {
  return async (arn: string, payload: Uint8Array, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    const bytes=Buffer.from(payload);parseFinalizerRequestV2(bytes);
    const version=/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/.exec(arn)?.[1];
    if (!version || await client.config.maxAttempts()!==1 || await client.config.region()!=='us-east-1')
      throw new Error('invalid finalizer transport configuration');
    const response=await client.send(new InvokeCommand({FunctionName:arn,InvocationType:'RequestResponse',Payload:bytes}),{abortSignal:signal});
    signal.throwIfAborted();
    const expected=Buffer.from(JSON.stringify({schema_version:'2.0.0',request_hash:contentHash(bytes),outcome:'completed'}));
    if (response.StatusCode!==200 || response.FunctionError || response.ExecutedVersion!==version
      || !response.Payload || response.Payload.length>1024 || !Buffer.from(response.Payload).equals(expected))
      throw new Error('finalizer result unconfirmed; inspect durable state');
  };
}
