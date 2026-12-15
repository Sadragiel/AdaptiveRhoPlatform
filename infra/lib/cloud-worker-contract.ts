import { createHash } from 'node:crypto';
export const taskClasses = ['generation', 'evaluation', 'selection', 'execution', 'reduction'] as const;
export type TaskClass = typeof taskClasses[number];
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const contentHash = (bytes: Uint8Array): string => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export interface WorkIdentity { experimentId: string; taskClass: TaskClass; configurationHash: string }
export function validateIdentity(identity: WorkIdentity): void {
  if (!identifier.test(identity.experimentId) || !taskClasses.includes(identity.taskClass)
    || !/^sha256:[a-f0-9]{64}$/.test(identity.configurationHash)) throw new Error('invalid work identity');
}
export function workKey(identity: WorkIdentity): string {
  validateIdentity(identity);
  return `jobs/${identity.taskClass}/${identity.experimentId}/${identity.configurationHash.slice(7)}`;
}
export interface WorkMessage extends WorkIdentity { readonly taskToken: string }
// Consume current Step 13 callback payload without propagating arbitrary input.
export function parseWorkMessage(body: string, expectedClass: TaskClass): WorkMessage {
  if (Buffer.byteLength(body, 'utf8') > 262144) throw new Error('worker message too large');
  let item: any;
  try { item = JSON.parse(body); } catch { throw new Error('invalid worker JSON'); }
  if (!item || typeof item !== 'object' || Array.isArray(item)
    || Object.keys(item).some(k => !['schema_version', 'task_class', 'task_token', 'experiment_id', 'input'].includes(k))
    || item.schema_version !== '1.0.0' || item.task_class !== expectedClass
    || typeof item.experiment_id !== 'string' || typeof item.task_token !== 'string'
    || item.task_token.length < 1 || item.task_token.length > 2048
    || !item.input || typeof item.input !== 'object' || Array.isArray(item.input)
    || item.input.experiment_id !== item.experiment_id || typeof item.input.configuration_hash !== 'string')
    throw new Error('invalid worker envelope');
  const result = { experimentId: item.experiment_id, taskClass: item.task_class,
    configurationHash: item.input.configuration_hash } as WorkMessage;
  validateIdentity(result);
  // Not a security boundary against deliberate access; prevents incidental JSON logs.
  Object.defineProperty(result, 'taskToken', { value: item.task_token, enumerable: false });
  return Object.freeze(result);
}
