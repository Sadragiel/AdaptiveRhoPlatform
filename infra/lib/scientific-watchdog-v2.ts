import { ECSClient, DescribeTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { DurableAdmission, watchdogTick } from './durable-execution.js';
import { EpochResultStore } from './epoch-result-store.js';
import { reconcileEpochTask } from './epoch-watchdog.js';
import { recoverScientificAttachmentV2 } from './scientific-launch-reconcile-v2.js';

/** Opt-in handler only; cloud update still requires matching reviewed IAM. */
export async function mixedScientificWatchdogTickV2(ecs: ECSClient, ledger: DurableAdmission, epochs: EpochResultStore,
  scientific: ScientificCampaignStoreV2, cluster: string, now: number) {
  return watchdogTick(ecs, ledger, cluster, now,
    arn => reconcileEpochTask(ecs, ledger, epochs, cluster, arn, now),
    (arn, tags) => reconcileScientificInventoryTaskV2(ecs, scientific, cluster, arn, tags, now));
}

/** Shared by both opt-in mixed inventories; preserve the legacy scientific
 * attachment/provenance path rather than duplicating it in a new watchdog. */
export async function reconcileScientificInventoryTaskV2(ecs:ECSClient, scientific:ScientificCampaignStoreV2,
  cluster:string, arn:string, tags:Readonly<Record<string,string>>, now:number) {
  const binding = await scientific.dispatchBinding(tags.ScientificCampaignId, tags.ScientificAttemptId);
  if (binding.dispatch.cluster !== cluster) throw new Error('scientific inventory cluster mismatch');
  if (!binding.owner.taskArn) await recoverScientificAttachmentV2(ecs, scientific,
    tags.ScientificCampaignId, tags.ScientificAttemptId, arn);
  else if (binding.owner.taskArn !== arn) throw new Error('scientific inventory attachment mismatch');
  return reconcileScientificTaskV2(ecs, scientific, tags.ScientificCampaignId, tags.ScientificAttemptId, now);
}

/** Attached-task reconciliation only, not yet wired into the deployed mixed
 * inventory. An unattached/lost-launch attempt remains unresolved, not stopped. */
export async function reconcileScientificTaskV2(ecs: ECSClient,
  store: Pick<ScientificCampaignStoreV2, 'watchdogBinding' | 'cancel' | 'stopIntent' | 'releaseStopped'>,
  campaign: string, attempt: string, now: number) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('invalid watchdog time');
  const { snapshot, owner, dispatch } = await store.watchdogBinding(campaign, attempt);
  const arn = owner.taskArn!;
  const response = await ecs.send(new DescribeTasksCommand({ cluster: dispatch.cluster, tasks: [arn], include: ['TAGS'] }));
  const task = response.tasks?.[0];
  if (response.failures?.length || response.tasks?.length !== 1 || task?.taskArn !== arn
    || task.clusterArn !== dispatch.cluster || task.taskDefinitionArn !== dispatch.task_definition)
    throw new Error('incomplete/mismatched scientific task observation');
  const tags: Record<string, string> = {};
  for (const tag of task.tags ?? []) {
    if (!tag.key || typeof tag.value !== 'string' || Object.hasOwn(tags, tag.key)) throw new Error('ambiguous scientific task tags');
    tags[tag.key] = tag.value;
  }
  if (tags.ScientificCampaignId !== campaign || tags.ScientificAttemptId !== attempt
    || tags.ScientificConfigurationHash !== snapshot.registration.configurationHash)
    throw new Error('scientific task tags mismatch');
  if (task.lastStatus === 'STOPPED') {
    if (!owner.stopped) await store.releaseStopped(campaign, attempt, { taskArn: arn, lastStatus: 'STOPPED' });
    return 'STOPPED' as const;
  }
  if (owner.stopped || !['PROVISIONING', 'PENDING', 'ACTIVATING', 'RUNNING', 'DEACTIVATING', 'STOPPING', 'DEPROVISIONING'].includes(task.lastStatus ?? ''))
    throw new Error('invalid/nonterminal released scientific task');
  const created = task.createdAt?.getTime();
  if (!Number.isFinite(created) || created! < 0 || created! > now * 1000) throw new Error('invalid scientific task creation time');
  const stage = snapshot.registration.envelope.stages[owner.stage];
  if (snapshot.state.cancelled || now >= snapshot.state.deadline || now >= dispatch.deadline
    || now * 1000 - created! >= stage.taskDeadlineSeconds * 1000) {
    // A deadline stops the campaign, not just this worker; future reservations
    // observe the same durable cancellation bit. Capacity is not refunded here.
    if (!snapshot.state.cancelled) await store.cancel(campaign);
    const first = await store.stopIntent(campaign, attempt, arn, now);
    await ecs.send(new StopTaskCommand({ cluster: dispatch.cluster, task: arn, reason: 'Adaptive Rho scientific-v2 watchdog stop' }));
    if (now - first > snapshot.registration.envelope.stopGraceSeconds) throw new Error('scientific task stop grace exceeded');
    return 'STOP_REQUESTED' as const;
  }
  return 'ACTIVE' as const;
}
