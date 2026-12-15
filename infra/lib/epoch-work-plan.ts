import { createHash } from 'node:crypto';

export interface EpochWorkPlan {
  schema_version: '14B.work-plan.1';
  campaign_id: string; epoch_id: string; experiment_id: string;
  configuration_hash: string; execution_profile_hash: string;
  distinguished_bits: number; batch_size: number; desired_workers: number;
  task_allocation: number; restart_limit: number; logical_partitions: number;
  maximum_concurrent_workers: number; maximum_total_starts: number; deadline_unix_seconds: number;
}
export interface AdaptiveEpochWorkPlan extends Omit<EpochWorkPlan, 'schema_version'> {
  schema_version: '14B.work-plan.2';
}
const digest = (text: string) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const id = (value: unknown) => typeof value === 'string' && !/[\r\n]/.test(value) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const hash = (value: unknown) => typeof value === 'string' && value.length === 71 && /^sha256:[a-f0-9]{64}$/.test(value);
const integer = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;

export function executionProfileHash(p: Omit<EpochWorkPlan, 'schema_version'>): string {
  return digest(['execution-profile-1.0', p.distinguished_bits, p.batch_size, p.desired_workers,
    p.task_allocation, p.restart_limit, p.configuration_hash, p.epoch_id, p.experiment_id].join('|'));
}

export function serializeEpochWorkPlan(p: EpochWorkPlan): string {
  if (!p || p.schema_version !== '14B.work-plan.1') throw new Error('legacy route requires work-plan.1');
  return serializePlan(p, 3);
}

/** Explicit opt-in only. Legacy consumers continue to reject work-plan.2. */
export function serializeAdaptiveEpochWorkPlan(p: AdaptiveEpochWorkPlan): string {
  if (!p || p.schema_version !== '14B.work-plan.2') throw new Error('adaptive route requires work-plan.2');
  return serializePlan(p, 16);
}

function serializePlan(p: EpochWorkPlan | AdaptiveEpochWorkPlan, maximumStarts: number): string {
  if (!id(p.campaign_id) || !id(p.epoch_id) || !id(p.experiment_id)
    || !hash(p.configuration_hash) || !hash(p.execution_profile_hash)
    || !integer(p.distinguished_bits, 1, 30) || !integer(p.batch_size, 1, 1024)
    || !integer(p.desired_workers, 1, 2) || !integer(p.task_allocation, 1, 8) || !integer(p.restart_limit, 1, 32)
    || !integer(p.logical_partitions, 1, 2) || !integer(p.maximum_concurrent_workers, 1, 2)
    || !integer(p.maximum_total_starts, p.logical_partitions, maximumStarts)
    || !integer(p.deadline_unix_seconds, 1, Number.MAX_SAFE_INTEGER)
    || p.desired_workers > p.maximum_concurrent_workers || p.desired_workers > p.logical_partitions
    || p.execution_profile_hash !== executionProfileHash(p)) throw new Error('invalid epoch work plan');
  const canonical: EpochWorkPlan | AdaptiveEpochWorkPlan = {
    schema_version: p.schema_version, campaign_id: p.campaign_id, epoch_id: p.epoch_id,
    experiment_id: p.experiment_id, configuration_hash: p.configuration_hash, execution_profile_hash: p.execution_profile_hash,
    distinguished_bits: p.distinguished_bits, batch_size: p.batch_size, desired_workers: p.desired_workers,
    task_allocation: p.task_allocation, restart_limit: p.restart_limit, logical_partitions: p.logical_partitions,
    maximum_concurrent_workers: p.maximum_concurrent_workers, maximum_total_starts: p.maximum_total_starts,
    deadline_unix_seconds: p.deadline_unix_seconds,
  };
  if (Object.keys(p).length !== Object.keys(canonical).length || Object.keys(p).some(k => !Object.hasOwn(canonical, k)))
    throw new Error('unknown work plan field');
  return JSON.stringify(canonical);
}

export const epochWorkPlanHash = (plan: EpochWorkPlan): string => digest(serializeEpochWorkPlan(plan));
export const adaptiveEpochWorkPlanHash = (plan: AdaptiveEpochWorkPlan): string => digest(serializeAdaptiveEpochWorkPlan(plan));

export function parseAdaptiveEpochWorkPlan(text: string, expectedWireHash: string): AdaptiveEpochWorkPlan {
  if (typeof text !== 'string' || text.length > 4096 || digest(text) !== expectedWireHash)
    throw new Error('adaptive plan bytes or expected wire hash invalid');
  const plan = JSON.parse(text) as AdaptiveEpochWorkPlan;
  if (serializeAdaptiveEpochWorkPlan(plan) !== text) throw new Error('noncanonical adaptive work plan');
  return plan;
}

export function parseEpochWorkPlan(text: string, expectedWireHash: string): EpochWorkPlan {
  if (typeof text !== 'string' || text.length > 4096 || digest(text) !== expectedWireHash)
    throw new Error('plan bytes or expected wire hash invalid');
  const plan = JSON.parse(text) as EpochWorkPlan;
  if (serializeEpochWorkPlan(plan) !== text) throw new Error('noncanonical work plan');
  return plan;
}

export function* epochWalkIndices(plan: EpochWorkPlan, partition: number, walkCount: number): Generator<number> {
  serializeEpochWorkPlan(plan);
  if (!integer(partition, 0, plan.logical_partitions - 1) || !integer(walkCount, 0, 2147483647))
    throw new Error('invalid logical walk partition');
  for (let i = partition; i < walkCount; i += plan.logical_partitions) yield i;
}
