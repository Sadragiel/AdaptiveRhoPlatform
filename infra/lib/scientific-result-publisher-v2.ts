import { contentHash } from './cloud-worker-contract.js';
import { parseScientificBoundWorkV2 as parseScientificWorkV2, ScientificStageV2, scientificWorkKeyV2, StageArtifactV2 } from './scientific-work-contract-v2.js';
import { parseStageManifestV2 } from './scientific-stage-inputs-v2.js';

export interface ScientificPublicationPortsV2 {
  /** Must enforce insert-only storage and return an immutable version. No retries
   * after an uncertain reply; production adapter must use maxAttempts=1. */
  putIfAbsent(key: string, bytes: Uint8Array, signal: AbortSignal): Promise<string>;
  read(key: string, version: string, signal: AbortSignal): Promise<Uint8Array>;
  /** Trusted host's campaign/claim fence; never supplied in the queue payload. */
  guard(): Promise<void>;
}
/** Publishes a structurally/provenance-checked candidate snapshot, then reads each
 * exact version back. Publication itself is NOT semantic acceptance: cloud
 * controller candidates require independent finalizer/validator before acceptance.
 * Does not accept a stage, send callbacks, release or start tasks.
 * Partial/uncertain publication is retained for read-only reconciliation. */
export async function publishScientificResultV2(body: string, stage: ScientificStageV2, image: string,
  input: readonly { path: string; bytes: Uint8Array }[], ports: ScientificPublicationPortsV2, signal: AbortSignal,
  mode: 'serial' | 'pilot-execution-aggregate' = 'serial'): Promise<StageArtifactV2> {
  signal.throwIfAborted();
  const work = parseScientificWorkV2(body, stage), prefix = scientificWorkKeyV2(work.experiment_id, work.configuration_hash, stage);
  if (mode !== 'serial' && (mode !== 'pilot-execution-aggregate' || stage !== 'execution' || !work.experiment_id.startsWith('v2-pilot-')))
    throw new Error('invalid publication mode');
  if (!input.length || input.length > 4096) throw new Error('invalid publication file count');
  let total = 0;
  const files = input.map(f => {
    if (!(f.bytes instanceof Uint8Array) || (total += f.bytes.byteLength) > 100000000) throw new Error('publication exceeds bound');
    const bytes = Buffer.from(f.bytes), sha256 = contentHash(bytes);
    return { path: f.path, bytes, sha256, key: `${prefix}/objects/${sha256.slice(7)}` };
  });
  const manifest = (versions: ReadonlyMap<string, string>) => Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage,
    experiment_id: work.experiment_id, configuration_hash: work.configuration_hash, image_digest: image,
    dependencies: work.dependencies,
    files: files.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256, key: f.key, version_id: versions.get(f.key) ?? 'pending' })) }));
  const reference = (bytes: Uint8Array, version: string): StageArtifactV2 => ({ stage, experiment_id: work.experiment_id,
    configuration_hash: work.configuration_hash, key: `${prefix}/manifest.json`, version_id: version, sha256: contentHash(bytes) });
  // Validate every portable path, required file and provenance before any write.
  const preview = manifest(new Map());
  parseStageManifestV2(preview, reference(preview, 'pending'), image, work.dependencies);
  async function guarded() { signal.throwIfAborted(); await ports.guard(); signal.throwIfAborted(); }
  async function persist(key: string, bytes: Buffer, beforePut?: () => void) {
    await guarded();
    const expected = contentHash(bytes);
    beforePut?.();
    const version = await ports.putIfAbsent(key, Buffer.from(bytes), signal);
    if (typeof version !== 'string' || !version.length || version === 'null' || version.length > 1024
      || /[\x00-\x1f\x7f]/.test(version)) throw new Error('immutable version absent');
    await guarded();
    const stored = await ports.read(key, version, signal);
    if (stored.byteLength !== bytes.length || contentHash(stored) !== expected) throw new Error('published bytes mismatch');
    return version;
  }
  const versions = new Map<string, string>();
  if (mode === 'serial') {
    for (const f of files) if (!versions.has(f.key)) versions.set(f.key, await persist(f.key, f.bytes));
  } else {
    const unique = [...new Map(files.map(f => [f.key, f])).values()];
    for (let i = 0; i < unique.length; i += 4) {
      // Complete one fixed batch before entering another. Any failed readback
      // leaves only unreferenced immutable objects and no manifest.
      let fault: {cause: unknown} | undefined;
      const beforePut = () => { if(fault) throw fault.cause; };
      const batch = await Promise.allSettled(unique.slice(i, i + 4).map(async f => {
        try { return [f.key, await persist(f.key, f.bytes,beforePut)] as const; }
        catch(cause) { fault ??= {cause}; throw cause; }
      }));
      for (const receipt of batch) {
        if (receipt.status === 'rejected') throw receipt.reason;
        versions.set(...receipt.value);
      }
    }
  }
  const bytes = manifest(versions);
  parseStageManifestV2(bytes, reference(bytes, 'pending'), image, work.dependencies);
  const version = await persist(`${prefix}/manifest.json`, bytes);
  await guarded();
  return Object.freeze(reference(bytes, version));
}
