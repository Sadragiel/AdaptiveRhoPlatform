import {contentHash} from './cloud-worker-contract.js';
import {parseFinalizerRequestV2} from './scientific-finalizer-request-v2.js';

/** Contains a callback capability. Base64 is NOT encryption; never log/persist
 * this envelope in ordinary artifacts or enable workflow execution-data logs.
 * Only transport changes: ledger hash remains the exact inner request hash.
 */
export function encodeFinalizerEnvelopeV2(payload:Uint8Array) {
 const bytes=Buffer.from(payload);parseFinalizerRequestV2(bytes);
 return {transport:'scientific-finalizer-base64-v1',request_hash:contentHash(bytes),request_base64:bytes.toString('base64')};
}
export function decodeFinalizerEventV2(event:unknown):Buffer {
 if(event&&typeof event==='object'&&!Array.isArray(event)&&Object.hasOwn(event,'transport')) {
  const e=event as Record<string,unknown>;
  if(Object.keys(e).sort().join(',')!=='request_base64,request_hash,transport'
   ||e.transport!=='scientific-finalizer-base64-v1'||typeof e.request_hash!=='string'
   ||!/^sha256:[a-f0-9]{64}$/.test(e.request_hash)||typeof e.request_base64!=='string'
   ||e.request_base64.length<4||e.request_base64.length>87384)
   throw Error('invalid finalizer transport envelope');
  const bytes=Buffer.from(e.request_base64,'base64');
  if(bytes.toString('base64')!==e.request_base64||contentHash(bytes)!==e.request_hash)
   throw Error('corrupt finalizer transport envelope');
  parseFinalizerRequestV2(bytes);return bytes;
 }
 // Preserve existing direct callers; canonical validation is not relaxed.
 const bytes=Buffer.from(JSON.stringify(event));parseFinalizerRequestV2(bytes);return bytes;
}
