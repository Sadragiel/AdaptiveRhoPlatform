import assert from 'node:assert/strict';

/** Offline-tested experiment driver, not production worker code or launch authority.
 * Adapter must perform fresh reads and durable, conditional claim before StopTask.
 * In particular, claim must not be an in-memory flag in a real execution.
 */
export interface InterruptScope {
  experimentId: string; configurationHash: string; envelopeHash: string;
  clusterArn: string; taskDefinitionArn: string; imageDigest: string;
}
export interface InterruptSnapshot {
  observedAt: number; workflowStatus: string; cancelled: boolean; totalStarts: number;
  maxStarts: number; maxConcurrent: number; deadline: number;
  partition: number; partitionComplete: boolean; leaseExpires: number;
  taskArn: string; taskDefinitionArn: string; clusterArn: string;
  taskStatus: string; desiredStatus: string; startedBy: string;
  imageDigest: string; launchToken: string; slotTaskArn: string;
  slotEnvelopeHash: string; slotStopped: boolean;
  tags: { key?: string; value?: string }[];
}
export interface InterruptionPorts {
  inspect(): Promise<InterruptSnapshot>;
  /** Atomically writes immutable intent once per experiment, survives restart. */
  claim(intent: { experimentId: string; taskArn: string; observedAt: number }): Promise<boolean>;
  /** SDK adapter must use maxAttempts:1; no automatic mutation retry. */
  stop(taskArn: string): Promise<void>;
}
export function validateScope(s: InterruptScope): void {
  assert.match(s.experimentId, /^step14b-interrupt-[a-z0-9-]{1,50}$/);
  assert.match(s.configurationHash, /^sha256:[a-f0-9]{64}$/);
  assert.match(s.envelopeHash, /^[a-f0-9]{64}$/);
  assert.match(s.imageDigest, /^sha256:[a-f0-9]{64}$/);
  assert.match(s.clusterArn, /^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/);
  assert.equal(s.taskDefinitionArn, s.clusterArn.replace(':cluster/adaptive-rho-dev-execution', ':task-definition/adaptive-rho-dev-worker:5'));
}
export function eligibleTarget(s: InterruptScope, r: InterruptSnapshot, now: number): string | undefined {
  validateScope(s);
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(r.observedAt) && now >= r.observedAt && now - r.observedAt <= 5,
    'fresh snapshot required');
  assert.equal(r.maxStarts, 3); assert.equal(r.maxConcurrent, 2);
  for (const value of [r.cancelled, r.partitionComplete, r.slotStopped]) assert.equal(typeof value, 'boolean');
  assert.ok(Array.isArray(r.tags));
  assert.ok(Number.isSafeInteger(r.totalStarts) && r.totalStarts >= 0 && r.totalStarts <= 3);
  assert.ok(Number.isSafeInteger(r.deadline));
  // Missed timing is inconclusive, never another injection into a replacement.
  if (r.workflowStatus !== 'RUNNING' || r.cancelled || r.partitionComplete || r.totalStarts !== 2
    || r.taskStatus !== 'RUNNING' || r.desiredStatus !== 'RUNNING' || r.slotStopped || r.deadline - now < 420) return undefined;
  assert.equal(r.partition, 0);
  assert.ok(Number.isSafeInteger(r.leaseExpires) && r.leaseExpires > now, 'active work lease required');
  assert.equal(r.clusterArn, s.clusterArn); assert.equal(r.taskDefinitionArn, s.taskDefinitionArn);
  const prefix = s.clusterArn.replace(':cluster/', ':task/') + '/';
  assert.ok(r.taskArn.startsWith(prefix) && /^[a-f0-9]{32}$/.test(r.taskArn.slice(prefix.length)));
  assert.equal(r.slotTaskArn, r.taskArn); assert.equal(r.slotEnvelopeHash, s.envelopeHash);
  assert.equal(r.imageDigest, s.imageDigest);
  assert.match(r.launchToken, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  assert.equal(r.startedBy, r.launchToken);
  const tags = new Map<string, string>();
  for (const t of r.tags) { assert.ok(t.key && t.value !== undefined && !tags.has(t.key), 'missing or duplicate tag'); tags.set(t.key, t.value); }
  for (const [key, value] of Object.entries({ ExperimentId: s.experimentId, ConfigurationHash: s.configurationHash,
    EnvelopeHash: s.envelopeHash, LaunchToken: r.launchToken })) assert.equal(tags.get(key), value);
  return r.taskArn;
}
export async function interruptOnce(s: InterruptScope, ports: InterruptionPorts, clock: () => number) {
  validateScope(s);
  const snapshot = await ports.inspect(), target = eligibleTarget(s, snapshot, clock());
  if (!target) return 'inconclusive' as const;
  if (!await ports.claim({ experimentId: s.experimentId, taskArn: target, observedAt: snapshot.observedAt }))
    return 'already-claimed' as const;
  // Recheck after durable claim: never act on an old observation. A missed window
  // consumes this injection intent rather than choosing another task.
  const fresh = await ports.inspect();
  if (eligibleTarget(s, fresh, clock()) !== target) return 'inconclusive' as const;
  await ports.stop(target); // Failure/uncertain response propagates, intent remains.
  return 'stop-requested' as const; // Not proof of stopped task or successful recovery.
}
