import { lstat, realpath, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { inspectScientificInputsV2, ScientificInputPortsV2 } from './scientific-stage-inputs-v2.js';
import { ScientificStageV2 } from './scientific-work-contract-v2.js';

/** Host-owned private base only. Produces inputs, not a worker launch grant.
 * On failure, keep the unique partial workspace for diagnosis; no ready receipt.
 */
export async function materializeScientificInputsV2(base: string, body: string, stage: ScientificStageV2,
  ports: ScientificInputPortsV2, signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000)) {
  signal.throwIfAborted();
  const root = await realpath(base), info = await lstat(base);
  // Canonicalize host-selected parents (including Windows 8.3 temp paths),
  // while rejecting a linked base itself. All writes use the canonical root.
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('materialization base must be a private real directory');
  const cache = new Map<string, Buffer>();
  let cachedBytes = 0;
  const cacheKey = (key: string, version: string) => JSON.stringify([key, version]);
  const cachedPorts = { ...ports, async read(key: string, version: string) {
    signal.throwIfAborted();
    const k = cacheKey(key, version);
    if (!cache.has(k)) {
      const bytes = Buffer.from(await ports.read(key, version));
      signal.throwIfAborted(); cachedBytes += bytes.length;
      if (cachedBytes > 102_000_000) throw new Error('materialization cache exceeds bound');
      cache.set(k, bytes);
    }
    return Buffer.from(cache.get(k)!);
  } };
  const proof = await inspectScientificInputsV2(body, stage, cachedPorts, clock);
  signal.throwIfAborted();
  const workspace = await mkdtemp(join(root, 'scientific-'));
  for (const manifest of proof.manifests) {
    for (const file of manifest.files) {
      signal.throwIfAborted();
      // Names were validated by parseStageManifestV2; only we create descendants.
      const destination = join(workspace, 'artifacts', manifest.stage, ...file.path.split('/'));
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, cache.get(cacheKey(file.key, file.version_id))!, { flag: 'wx', mode: 0o400 });
    }
  }
  const after = await inspectScientificInputsV2(body, stage, cachedPorts, clock);
  if (after.campaignRevision !== proof.campaignRevision || after.campaignDigest !== proof.campaignDigest)
    throw new Error('campaign changed during materialization');
  signal.throwIfAborted();
  // No callback token or credentials in the disk receipt.
  await writeFile(join(workspace, 'inputs-ready.json'), JSON.stringify(proof), { flag: 'wx', mode: 0o400 });
  return Object.freeze({ workspace, proof });
}
