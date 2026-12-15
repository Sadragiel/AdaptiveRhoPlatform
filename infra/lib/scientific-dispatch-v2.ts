import { ScientificWorkV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';

export interface ScientificDispatchV2 {
  version: '14B.scientific-dispatch.2'; cluster: string; task_definition: string;
  image_digest: string; code_revision: string; deadline: number;
  settings: { key: string; version_id: string; sha256: string; bytes: number };
}
export function parseScientificDispatchV2(value: unknown, work: Pick<ScientificWorkV2, 'experiment_id' | 'configuration_hash' | 'task_class'>): ScientificDispatchV2 {
  const d: any = value;
  const fields = (x: any, keys: string[]) => !!x && typeof x === 'object' && !Array.isArray(x)
    && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
  const match = (x: unknown, re: RegExp) => typeof x === 'string' && !/[\r\n]/.test(x) && re.test(x);
  if (!fields(d, ['version', 'cluster', 'task_definition', 'image_digest', 'code_revision', 'deadline', 'settings'])
    || d.version !== '14B.scientific-dispatch.2'
    || !match(d.cluster, /^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/)
    || !match(d.task_definition, /^arn:aws:ecs:us-east-1:[0-9]{12}:task-definition\/adaptive-rho-dev-[a-z-]+:[1-9][0-9]*$/)
    || d.cluster.split(':')[4] !== d.task_definition.split(':')[4]
    || !match(d.image_digest, /^sha256:[a-f0-9]{64}$/) || !match(d.code_revision, /^[a-f0-9]{40}$/)
    || !Number.isSafeInteger(d.deadline) || d.deadline < 1
    || !fields(d.settings, ['key', 'version_id', 'sha256', 'bytes'])
    || !match(d.settings.sha256, /^sha256:[a-f0-9]{64}$/)
    || typeof d.settings.version_id !== 'string' || !d.settings.version_id.length || d.settings.version_id === 'null'
    || d.settings.version_id.length > 1024 || /[\x00-\x1f\x7f]/.test(d.settings.version_id)
    || !Number.isSafeInteger(d.settings.bytes) || d.settings.bytes < 2 || d.settings.bytes > 262144)
    throw new Error('invalid scientific dispatch');
  if (d.settings.key !== `${scientificWorkKeyV2(work.experiment_id, work.configuration_hash, work.task_class)}/settings/${d.settings.sha256.slice(7)}`)
    throw new Error('settings outside scientific stage');
  return Object.freeze({ version: d.version, cluster: d.cluster, task_definition: d.task_definition,
    image_digest: d.image_digest, code_revision: d.code_revision, deadline: d.deadline,
    settings: Object.freeze({ key: d.settings.key, version_id: d.settings.version_id, sha256: d.settings.sha256, bytes: d.settings.bytes }) });
}
