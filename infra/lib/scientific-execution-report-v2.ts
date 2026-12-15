import { scientificWorkKeyV2 } from './scientific-work-contract-v2.js';

/** A worker's untrusted, immutable object reference. NOT stage acceptance. */
export interface ScientificExecutionReportV2 {
  key: string; version_id: string; sha256: string; bytes: number;
}
export function parseScientificExecutionReportV2(value: unknown, campaign: string,
  configurationHash: string): Readonly<ScientificExecutionReportV2> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid execution report');
  const r = value as ScientificExecutionReportV2;
  if (Object.keys(r).length !== 4 || !['key', 'version_id', 'sha256', 'bytes'].every(k => Object.hasOwn(r, k))
    || typeof r.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(r.sha256)
    || r.key !== `${scientificWorkKeyV2(campaign, configurationHash, 'execution')}/objects/${r.sha256.slice(7)}`
    || typeof r.version_id !== 'string' || !r.version_id.length || r.version_id === 'null'
    || r.version_id.length > 1024 || /[\x00-\x1f\x7f]/.test(r.version_id)
    || !Number.isSafeInteger(r.bytes) || r.bytes < 1 || r.bytes > 100000000)
    throw new Error('invalid execution report reference');
  return Object.freeze({ key: r.key, version_id: r.version_id, sha256: r.sha256, bytes: r.bytes });
}
