import { ECSClient, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';

/** Observation-only recovery of a lost RunTask/attachment response. No launch,
 * stop, retry or budget refund. Watchdog must reconcile terminal status next. */
export async function recoverScientificAttachmentV2(ecs: ECSClient,
  store: Pick<ScientificCampaignStoreV2, 'inspectLaunch' | 'attach'>,
  campaign: string, attempt: string, taskArn: string) {
  const b = await store.inspectLaunch(campaign, attempt);
  if (typeof taskArn !== 'string' || !taskArn.startsWith(b.dispatch.cluster.replace(':cluster/', ':task/') + '/')
    || !/\/[a-f0-9]{32}$/.test(taskArn) || /[\r\n]/.test(taskArn)
    || (b.owner.taskArn !== null && b.owner.taskArn !== taskArn)) throw new Error('unapproved recovery task');
  const result = await ecs.send(new DescribeTasksCommand({ cluster: b.dispatch.cluster, tasks: [taskArn], include: ['TAGS'] }));
  const task = result.tasks?.[0];
  if (result.failures?.length || result.tasks?.length !== 1 || task?.taskArn !== taskArn
    || task.clusterArn !== b.dispatch.cluster || task.taskDefinitionArn !== b.dispatch.task_definition
    || task.startedBy !== b.launchToken) throw new Error('recovery observation mismatch');
  const tags: Record<string, string> = Object.create(null);
  for (const t of task.tags ?? []) {
    if (!t.key || typeof t.value !== 'string' || Object.hasOwn(tags, t.key)) throw new Error('ambiguous recovery tags');
    tags[t.key] = t.value;
  }
  if (tags.ScientificCampaignId !== campaign || tags.ScientificAttemptId !== attempt
    || tags.ScientificConfigurationHash !== b.snapshot.registration.configurationHash
    || tags.ScientificDispatchHash !== b.dispatchDigest) throw new Error('recovery tags mismatch');
  // Attachment after deadline/cancel is intentional: it lets the watchdog stop
  // the real task. STOPPED is not inferred and capacity is not released here.
  await store.attach(campaign, attempt, taskArn);
  return { attached: true as const };
}
