import { contentHash } from './cloud-worker-contract.js';
/** Canonical ASCII encoder for the Python frozen-scope loader. Shape/semantic
 * validation by that loader is mandatory before packaging or publishing. */
export function encodeValidatorScopeV2(scope: Record<string, unknown>): { bytes: Uint8Array; hash: string } {
  function canonical(value: unknown): unknown {
    if (typeof value === 'string') {
      if (!/^[\x20-\x7e]*$/.test(value)) throw new Error('scope must be ASCII');
      return value;
    }
    if (typeof value === 'boolean') return value;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('invalid scope value');
    return Object.fromEntries(Object.keys(value).sort().map(key => {
      if (!/^[a-z_]+$/.test(key)) throw new Error('invalid scope field');
      return [key, canonical((value as Record<string, unknown>)[key])];
    }));
  }
  const bytes = Buffer.from(JSON.stringify(canonical(scope)));
  if (bytes.byteLength > 131072) throw new Error('scope too large');
  return { bytes, hash: contentHash(bytes) };
}
