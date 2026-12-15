import { contentHash } from './cloud-worker-contract.js';

export interface ValidatorPinV2 { functionArn: string; codeHash: string }
export interface ValidatorReceiptV2 { payloadHash: string; requestHash: string; responseHash: string;
  functionArn: string; codeHash: string; executedVersion: string }
export interface ValidatorInvokePortV2 {
  // Production SDK transport MUST use maxAttempts:1 and the supplied signal.
  // No aliases, asynchronous invocation, retry or fallback implementation.
  invoke(input: { FunctionName: string; InvocationType: 'RequestResponse'; Payload: Uint8Array },
    signal: AbortSignal): Promise<{ StatusCode?: number; FunctionError?: string;
      ExecutedVersion?: string; Payload?: Uint8Array }>;
  // Real controller-owned accepted-record/revision checks, not worker flags.
  checkState(): Promise<void>;
}

/** Transport binding only, not semantic validation or acceptance. Contract bytes
 * must come from a trusted, separately validated controller request builder.
 * CodeHash must be verified against the qualified Lambda version at deployment.
 * A returned code hash alone is NOT proof of deployed code identity.
 * Never replay automatically after an uncertain invocation outcome. */
export async function invokeScientificValidatorV2(contract: Uint8Array, pin: ValidatorPinV2,
  deadline: number, ports: ValidatorInvokePortV2, signal: AbortSignal,
  clock = () => Math.floor(Date.now() / 1000)): Promise<ValidatorReceiptV2> {
  const match = /^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/.exec(pin.functionArn);
  if (!match || !/^sha256:[a-f0-9]{64}$/.test(pin.codeHash)
    || !Number.isSafeInteger(deadline) || deadline < 1 || !contract.byteLength || contract.byteLength > 65536)
    throw new Error('invalid pinned validator request');
  // Snapshot caller-owned mutable inputs before any asynchronous boundary.
  const functionArn = pin.functionArn; const codeHash = pin.codeHash;
  const request = Buffer.from(contract); const requestHash = contentHash(request);
  const payload = Buffer.from(JSON.stringify({ schema_version: '2.0.0', request_hash: requestHash,
    code_hash: codeHash, deadline, contract_base64: request.toString('base64') }));
  const active = () => { signal.throwIfAborted(); const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || now >= deadline) throw new Error('validator deadline expired'); };
  active(); await ports.checkState(); active();
  const response = await ports.invoke({ FunctionName: functionArn, InvocationType: 'RequestResponse', Payload: payload }, signal);
  active();
  if (response.StatusCode !== 200 || response.FunctionError !== undefined || response.ExecutedVersion !== match[1]
    || !response.Payload || response.Payload.byteLength > 1024) throw new Error('validator invocation failed');
  const expected = JSON.stringify({ schema_version: '2.0.0', request_hash: requestHash,
    code_hash: codeHash, verdict: 'accepted' });
  // Exact wire format: rejects duplicate JSON keys, trailing bytes, unknown fields
  // and malformed UTF-8 without ambiguous parser normalization.
  if (!Buffer.from(response.Payload).equals(Buffer.from(expected))) throw new Error('unbound validator verdict');
  await ports.checkState(); active();
  // Durable acceptance still needs the store's own conditional transaction fence.
  return Object.freeze({payloadHash:contentHash(payload),requestHash,responseHash:contentHash(response.Payload),
    functionArn,codeHash,executedVersion:match[1]});
}
