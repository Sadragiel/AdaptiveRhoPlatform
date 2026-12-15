export const SCHEMA_VERSION = '1.0.0';

export interface Submission {
  schema_version: typeof SCHEMA_VERSION;
  experiment_id: string;
  configuration_hash: string;
  idempotency_key: string;
  estimated_cost_usd: number;
  mode: 'smoke' | 'standard';
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const sha256 = /^sha256:[0-9a-f]{64}$/;

export function parseSubmission(value: unknown, maximumCostUsd: number): Submission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be an object');
  const item = value as Record<string, unknown>;
  const allowed = new Set(['schema_version', 'experiment_id', 'configuration_hash', 'idempotency_key', 'estimated_cost_usd', 'mode']);
  if (Object.keys(item).some(key => !allowed.has(key))) throw new Error('unknown submission property');
  if (item.schema_version !== SCHEMA_VERSION) throw new Error('unsupported schema_version');
  if (typeof item.experiment_id !== 'string' || !identifier.test(item.experiment_id)) throw new Error('invalid experiment_id');
  if (typeof item.configuration_hash !== 'string' || !sha256.test(item.configuration_hash)) throw new Error('invalid configuration_hash');
  if (typeof item.idempotency_key !== 'string' || !identifier.test(item.idempotency_key)) throw new Error('invalid idempotency_key');
  if (typeof item.estimated_cost_usd !== 'number' || !Number.isFinite(item.estimated_cost_usd) ||
      item.estimated_cost_usd <= 0 || item.estimated_cost_usd > maximumCostUsd) throw new Error('estimated cost exceeds experiment cap');
  if (item.mode !== 'smoke' && item.mode !== 'standard') throw new Error('invalid mode');
  return item as unknown as Submission;
}

export function isExperimentId(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

export function isIdempotentReplay(existingKey: unknown, requestedKey: string): boolean {
  return typeof existingKey === 'string' && existingKey === requestedKey;
}

export const terminalStatuses = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED']);

export function mayRequestCancellation(status: string): boolean {
  return !terminalStatuses.has(status);
}
