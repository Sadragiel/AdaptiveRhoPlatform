import { contentHash } from './cloud-worker-contract.js';

// Intentionally separate from the deployed v1 taskClasses and workKey namespace.
export const scientificStagesV2 = ['generation', 'evaluation', 'training', 'selection', 'execution', 'reduction'] as const;
export type ScientificStageV2 = typeof scientificStagesV2[number];
export interface StageArtifactV2 {
  stage: ScientificStageV2;
  experiment_id: string;
  configuration_hash: string;
  key: string;
  version_id: string;
  sha256: string;
}
export interface ScientificWorkV2 {
  schema_version: '2.0.0';
  task_class: ScientificStageV2;
  experiment_id: string;
  configuration_hash: string;
  dependencies: readonly StageArtifactV2[];
  readonly taskToken: string;
  readonly callbackTokenHash: string;
}
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hash = /^sha256:[a-f0-9]{64}$/;
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k)))
    throw new Error('invalid v2 fields');
  return value as Record<string, unknown>;
}
function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}
function safeText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}
export function scientificWorkKeyV2(experimentId: string, configurationHash: string, stage: ScientificStageV2): string {
  if (!matches(experimentId, id) || !matches(configurationHash, hash) || !scientificStagesV2.includes(stage))
    throw new Error('invalid v2 identity');
  return `jobs/v2/${stage}/${experimentId}/${configurationHash.slice(7)}`;
}
export function parseStageArtifactV2(value: unknown, experimentId: string, configurationHash: string, stage: ScientificStageV2): StageArtifactV2 {
  const d = record(value, ['stage', 'experiment_id', 'configuration_hash', 'key', 'version_id', 'sha256']);
  const prefix = scientificWorkKeyV2(experimentId, configurationHash, stage);
  if (d.stage !== stage || d.experiment_id !== experimentId || d.configuration_hash !== configurationHash
    || d.key !== `${prefix}/manifest.json` || !safeText(d.version_id, 1024) || d.version_id === 'null'
    || !matches(d.sha256, hash)) throw new Error('invalid v2 dependency');
  return Object.freeze({ stage, experiment_id: experimentId, configuration_hash: configurationHash,
    key: d.key, version_id: d.version_id, sha256: d.sha256 });
}
export function parseScientificWorkV2(body: string, expected: ScientificStageV2): ScientificWorkV2 {
  return parseWork(body, expected, false);
}
/** Internal worker view accepts a hash instead of the bearer token. Never use
 * this parser at queue ingress or callback/launch transport boundaries. */
export function parseScientificBoundWorkV2(body: string, expected: ScientificStageV2): ScientificWorkV2 {
  if (Buffer.byteLength(body, 'utf8') > 262144) throw new Error('v2 message too large');
  let item: any; try { item = JSON.parse(body); } catch { throw new Error('invalid v2 JSON'); }
  return parseWork(body, expected, !!item && Object.hasOwn(item, 'callback_token_hash'));
}
function parseWork(body: string, expected: ScientificStageV2, hashOnly: boolean): ScientificWorkV2 {
  if (Buffer.byteLength(body, 'utf8') > 262144) throw new Error('v2 message too large');
  let json: unknown;
  try { json = JSON.parse(body); } catch { throw new Error('invalid v2 JSON'); }
  const item = record(json, ['schema_version', 'task_class', 'experiment_id', 'configuration_hash', 'dependencies', hashOnly ? 'callback_token_hash' : 'task_token']);
  if (item.schema_version !== '2.0.0' || item.task_class !== expected || !scientificStagesV2.includes(expected)
    || !matches(item.experiment_id, id) || !matches(item.configuration_hash, hash)
    || (hashOnly ? !matches(item.callback_token_hash, hash) : !safeText(item.task_token, 2048))
    || !Array.isArray(item.dependencies)) throw new Error('invalid v2 envelope');
  // Full ordered ancestry: selection must carry training, not only spectral labels.
  // Cross-run model reuse requires a future explicit compatibility contract.
  const ancestors = scientificStagesV2.slice(0, scientificStagesV2.indexOf(expected));
  if (item.dependencies.length !== ancestors.length) throw new Error('incomplete v2 lineage');
  const dependencies = item.dependencies.map((value: unknown, index: number): StageArtifactV2 => {
    return parseStageArtifactV2(value, item.experiment_id as string, item.configuration_hash as string, ancestors[index]);
  });
  const result = { schema_version: '2.0.0' as const, task_class: expected, experiment_id: item.experiment_id,
    configuration_hash: item.configuration_hash, dependencies: Object.freeze(dependencies) } as ScientificWorkV2;
  Object.defineProperty(result, 'callbackTokenHash', { value: hashOnly ? item.callback_token_hash : contentHash(Buffer.from(item.task_token as string)), enumerable: false });
  Object.defineProperty(result, 'taskToken', hashOnly
    ? { get() { throw new Error('worker view has no callback token'); }, enumerable: false }
    : { value: item.task_token, enumerable: false });
  return Object.freeze(result);
}
// Transport must fetch the exact version from the trusted bucket; no URI in the message.
export function verifyStageManifestBytesV2(ref: StageArtifactV2, bytes: Uint8Array): void {
  if (contentHash(bytes) !== ref.sha256) throw new Error('v2 manifest hash mismatch');
}
