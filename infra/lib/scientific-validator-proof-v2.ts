import { contentHash } from './cloud-worker-contract.js';

/** Call only after controller state/task/membership verification. The enclosing
 * invocation hash binds proof and request together; IAM authenticates the caller.
 * Hashes are not signatures and this function grants no acceptance authority. */
export function bindControllerProofV2(contract: Uint8Array, scopeHash: string,
  snapshot: { revision: number; digest: string }, executionFiles: ReadonlyMap<string, Uint8Array> | null,
  allowPilotInventory = false): Uint8Array {
  const fileCount = executionFiles?.size ?? 0;
  if (!/^sha256:[a-f0-9]{64}$/.test(scopeHash) || !/^sha256:[a-f0-9]{64}$/.test(snapshot.digest)
    || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 || !contract.byteLength || contract.byteLength > 65536
    || (executionFiles !== null && (fileCount < 1 || fileCount > (allowPilotInventory ? 4096 : 64))))
    throw new Error('invalid controller proof inputs');
  const request = Buffer.from(contract);
  const binding = { request_hash: contentHash(request), scope_hash: scopeHash,
    snapshot_digest: snapshot.digest, snapshot_revision: snapshot.revision };
  // Commit the entire verified inventory without placing hundreds of names and
  // hashes on the wire. Sorted path/hash pairs use the manifest's ASCII paths.
  const proof = Buffer.from(JSON.stringify(executionFiles && fileCount > 64
    ? { schema_version: '2.1.0', ...binding, execution_file_inventory: {
      count: fileCount,
      sha256: contentHash(Buffer.from(JSON.stringify([...executionFiles.keys()].sort()
        .map(name => [name, contentHash(executionFiles.get(name)!)])))) } }
    : { schema_version: '2.0.0', ...binding, execution_files: executionFiles === null ? null
      : Object.fromEntries([...executionFiles].map(([name, bytes]) => [name, contentHash(bytes)])) }));
  const envelope = Buffer.from(JSON.stringify({ schema_version: '2.0.0', kind: 'controller-scoped',
    contract_base64: request.toString('base64'), proof_base64: proof.toString('base64'), proof_hash: contentHash(proof) }));
  if (envelope.byteLength > 65536) throw new Error('controller-scoped request exceeds wire budget');
  return envelope;
}
