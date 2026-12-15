import { contentHash } from './cloud-worker-contract.js';
import type { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseScientificBoundWorkV2 as parseScientificWorkV2, scientificWorkKeyV2, ScientificStageV2, StageArtifactV2 } from './scientific-work-contract-v2.js';

export interface StageFileV2 { path: string; key: string; version_id: string; sha256: string; bytes: number }
export interface StageManifestV2 {
  schema_version: '2.0.0'; stage: ScientificStageV2; experiment_id: string;
  configuration_hash: string; image_digest: string;
  dependencies: readonly StageArtifactV2[]; files: readonly StageFileV2[];
}
export interface ScientificInputPortsV2 {
  campaign: Pick<ScientificCampaignStoreV2, 'inspect'>;
  // Must read accepted completion records, never arbitrary uploaded manifests.
  // Production completion writer/host binding is a separate integration gate.
  completed(campaignId: string, stage: ScientificStageV2): Promise<StageArtifactV2>;
  read(key: string, version: string): Promise<Uint8Array>;
}
const hash = /^sha256:[a-f0-9]{64}$/;
function fields(value: any, names: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== names.length
    || names.some(k => !Object.hasOwn(value, k))) throw new Error('invalid stage manifest fields');
}
function sameRef(a: StageArtifactV2, b: StageArtifactV2): boolean {
  return !!a && !!b && a.stage === b.stage && a.experiment_id === b.experiment_id
    && a.configuration_hash === b.configuration_hash && a.key === b.key && a.version_id === b.version_id && a.sha256 === b.sha256;
}
export function parseStageManifestV2(bytes: Uint8Array, ref: StageArtifactV2, imageDigest: string,
  ancestors: readonly StageArtifactV2[]): StageManifestV2 {
  if (bytes.byteLength > 262144 || contentHash(bytes) !== ref.sha256) throw new Error('stage manifest size/hash mismatch');
  let m: any;
  try { m = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error('invalid stage manifest JSON'); }
  fields(m, ['schema_version', 'stage', 'experiment_id', 'configuration_hash', 'image_digest', 'dependencies', 'files']);
  if (m.schema_version !== '2.0.0' || m.stage !== ref.stage || m.experiment_id !== ref.experiment_id
    || m.configuration_hash !== ref.configuration_hash || m.image_digest !== imageDigest
    || typeof imageDigest !== 'string' || !hash.test(imageDigest) || !Array.isArray(m.dependencies)
    || m.dependencies.length !== ancestors.length || m.dependencies.some((r: StageArtifactV2, i: number) => !sameRef(r, ancestors[i]))
    || !Array.isArray(m.files) || !m.files.length || m.files.length > 4096) throw new Error('stage manifest provenance mismatch');
  const prefix = scientificWorkKeyV2(m.experiment_id, m.configuration_hash, m.stage);
  for (const dependency of m.dependencies) fields(dependency, ['stage', 'experiment_id', 'configuration_hash', 'key', 'version_id', 'sha256']);
  let total = 0; const names = new Set<string>();
  for (const f of m.files) {
    fields(f, ['path', 'key', 'version_id', 'sha256', 'bytes']);
    if (typeof f.path !== 'string' || f.path.length > 512 || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(f.path)
      || f.path.split('/').some((p: string) => p === '.' || p === '..' || p.endsWith('.')
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) || names.has(f.path.toLowerCase())
      || typeof f.sha256 !== 'string' || !hash.test(f.sha256) || f.key !== `${prefix}/objects/${f.sha256.slice(7)}`
      || typeof f.version_id !== 'string' || !f.version_id.length || f.version_id === 'null' || f.version_id.length > 1024
      || /[\x00-\x1f\x7f]/.test(f.version_id) || !Number.isSafeInteger(f.bytes) || f.bytes < 0)
      throw new Error('invalid stage file reference');
    names.add(f.path.toLowerCase()); total += f.bytes;
    if (total > 100_000_000) throw new Error('stage files exceed bounded local-v2 profile');
  }
  const pilot = m.files.some((f: StageFileV2) => f.path === 'pilot-stage-receipt.json');
  const pilotReduction = pilot && m.stage === 'reduction';
  const pilotReductionFiles = ['manifest.json', 'report.json', 'pilot-stage-receipt.json'];
  if (pilotReduction && (!/^v2-pilot-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(m.experiment_id)
      || m.files.length !== pilotReductionFiles.length))
    throw new Error('unexpected scientific pilot reduction manifest');
  if (pilot && !pilotReduction && !['generation', 'evaluation', 'training', 'selection'].includes(m.stage))
    throw new Error('pilot receipt on unsupported stage');
  const required = pilotReduction ? pilotReductionFiles
    : pilot ? (m.stage === 'training'
      ? ['manifest.json', 'accepted-model.onnx', 'dataset-metadata.json', 'pilot-stage-receipt.json']
      : ['manifest.json', 'pilot-stage-receipt.json'])
    : m.stage === 'training' ? ['manifest.json', 'accepted-model.onnx', 'dataset-metadata.json', 'v2-training-lineage.json']
    : m.stage === 'reduction' ? ['result.json'] : ['manifest.json'];
  if (required.some(n => !m.files.some((f: StageFileV2) => f.path === n))) throw new Error('required stage artifact absent');
  return Object.freeze({ ...m, dependencies: Object.freeze(m.dependencies.map((r: StageArtifactV2) => Object.freeze({ ...r }))),
    files: Object.freeze(m.files.map((f: StageFileV2) => Object.freeze({ ...f }))) });
}

/** Point-in-time read-only proof. NOT a lease/reservation or launch permission.
 * Future host must recheck/fence this proof in its admission transaction. */
export async function inspectScientificInputsV2(body: string, stage: ScientificStageV2,
  ports: ScientificInputPortsV2, clock = () => Math.floor(Date.now() / 1000)) {
  const work = parseScientificWorkV2(body, stage);
  const before = await ports.campaign.inspect(work.experiment_id);
  const validate = (s: typeof before) => {
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || s.state.cancelled || now >= s.state.deadline
      || s.registration.campaignId !== work.experiment_id || s.registration.configurationHash !== work.configuration_hash)
      throw new Error('inactive/mismatched scientific campaign');
  };
  validate(before);
  const manifests: StageManifestV2[] = [];
  let totalBytes = 0;
  for (const [i, ref] of work.dependencies.entries()) {
    const accepted = await ports.completed(work.experiment_id, ref.stage);
    if (!sameRef(accepted, ref)) throw new Error('dependency not the accepted completion');
    const bytes = await ports.read(ref.key, ref.version_id);
    const manifest = parseStageManifestV2(bytes, ref, before.registration.envelope.stages[ref.stage].imageDigest, work.dependencies.slice(0, i));
    for (const f of manifest.files) {
      totalBytes += f.bytes;
      if (totalBytes > 100_000_000) throw new Error('combined inputs exceed bounded local-v2 profile');
      const data = await ports.read(f.key, f.version_id);
      if (data.byteLength !== f.bytes || contentHash(data) !== f.sha256) throw new Error('stage file content mismatch');
    }
    manifests.push(manifest);
  }
  // Recheck accepted references too; a completion port cannot silently switch
  // its accepted model/version during the potentially long file reads.
  for (const ref of work.dependencies) {
    if (!sameRef(await ports.completed(work.experiment_id, ref.stage), ref)) throw new Error('accepted completion changed');
  }
  const after = await ports.campaign.inspect(work.experiment_id);
  validate(after);
  if (before.revision !== after.revision || before.digest !== after.digest || before.canonical !== after.canonical)
    throw new Error('campaign changed during input verification');
  return Object.freeze({ campaignId: work.experiment_id, stage, configurationHash: work.configuration_hash,
    campaignRevision: after.revision, campaignDigest: after.digest, manifests: Object.freeze(manifests), totalBytes });
}
