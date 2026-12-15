import { validateIdentity } from '../../lib/cloud-worker-contract.js';
export interface DeliveryCleanupScope {
  experimentId: string; configurationHash: string; envelopeHash: string;
  clusterArn: string; taskDefinitionArn: string;
}
export interface DeliveryCleanupView {
  observedAt: number; deadline: number; workflowStatus: string; cancelled: boolean;
  slotsComplete: boolean; tasks: { arn: string; clusterArn: string; definition: string;
    token: string; startedBy: string; status: string; desiredStatus: string;
    tags: Record<string, string>; slotArn: string; slotEnvelopeHash: string }[];
}
export interface DeliveryCleanupPorts {
  inspect(): Promise<DeliveryCleanupView>;
  claimOnce(): Promise<boolean>;
  latchAdmission(): Promise<void>;
  stopTask(arn: string): Promise<void>;
  stopWorkflow(): Promise<void>;
}
/** Pure coordinator of a separately approved cleanup. No resource deletion or
 * lease/budget release. All targets validated BEFORE first mutation.
 */
export async function cleanupDelivery(scope: DeliveryCleanupScope, ports: DeliveryCleanupPorts,
  clock: () => number, approvedExperimentId: string): Promise<'preserved-success' | 'already-claimed' | 'requested'> {
  validateIdentity({ ...scope, taskClass: 'execution' });
  if (approvedExperimentId !== scope.experimentId || !/^step14b-delivery-[0-9]{8}-[a-z0-9]{8}$/.test(scope.experimentId)
    || !/^[a-f0-9]{64}$/.test(scope.envelopeHash)) throw new Error('cleanup not approved');
  const cluster = /^arn:aws:ecs:us-east-1:([0-9]{12}):cluster\/adaptive-rho-dev-execution$/.exec(scope.clusterArn);
  if (!cluster || scope.taskDefinitionArn !== `arn:aws:ecs:us-east-1:${cluster[1]}:task-definition/adaptive-rho-dev-worker:7`)
    throw new Error('unreviewed cleanup scope');
  const view = await ports.inspect();
  const fresh = () => { const now = clock(); if (!Number.isSafeInteger(view.observedAt) || !Number.isSafeInteger(now)
    || now < view.observedAt || now - view.observedAt > 5) throw new Error('stale cleanup snapshot'); };
  fresh();
  if (view.workflowStatus === 'SUCCEEDED') return 'preserved-success';
  if (!Number.isSafeInteger(view.deadline) || !['RUNNING','FAILED','TIMED_OUT','ABORTED'].includes(view.workflowStatus)
    || (view.workflowStatus === 'RUNNING' && !view.cancelled && clock() < view.deadline)) throw new Error('cleanup not due');
  if (!view.slotsComplete || view.tasks.length > 2) throw new Error('incomplete cleanup inventory');
  const seen = new Set<string>();
  for (const t of view.tasks) {
    const prefix = scope.clusterArn.replace(':cluster/', ':task/') + '/';
    if (!t.arn.startsWith(prefix) || !/^[a-f0-9]{32}$/.test(t.arn.slice(prefix.length)) || seen.has(t.arn)
      || t.clusterArn !== scope.clusterArn || t.definition !== scope.taskDefinitionArn || t.slotArn !== t.arn
      || t.slotEnvelopeHash !== scope.envelopeHash || t.startedBy !== t.token
      || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(t.token)
      || t.tags.ExperimentId !== scope.experimentId || t.tags.ConfigurationHash !== scope.configurationHash
      || t.tags.EnvelopeHash !== scope.envelopeHash || t.tags.LaunchToken !== t.token
      || !['PROVISIONING','PENDING','ACTIVATING','RUNNING','DEACTIVATING','STOPPING','DEPROVISIONING','STOPPED'].includes(t.status)
      || !['RUNNING','STOPPED'].includes(t.desiredStatus)) throw new Error('cleanup target mismatch');
    seen.add(t.arn);
  }
  if (!await ports.claimOnce()) return 'already-claimed';
  fresh(); await ports.latchAdmission();
  for (const t of view.tasks) {
    if (t.status !== 'STOPPED' && t.desiredStatus !== 'STOPPED') { fresh(); await ports.stopTask(t.arn); }
  }
  if (view.workflowStatus === 'RUNNING') { fresh(); await ports.stopWorkflow(); }
  return 'requested'; // Must still poll actual STOPPED and ledger reconciliation.
}
