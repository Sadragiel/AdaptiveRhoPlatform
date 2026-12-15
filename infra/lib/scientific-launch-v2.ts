import { ECSClient, DescribeTaskDefinitionCommand, RunTaskCommand } from '@aws-sdk/client-ecs';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ScientificStageV2, parseScientificWorkV2 } from './scientific-work-contract-v2.js';
import { ScientificLaunchHostV2, scientificLaunchRequestV2 } from './scientific-launch-request-v2.js';
import { recoverScientificAttachmentV2 } from './scientific-launch-reconcile-v2.js';

/** Trusted controller only. This function cannot register/reserve a campaign.
 * No queue deletion, callbacks, fallback provider or automatic RunTask retries.
 * Requires separate deployment/run approval and the matching container entry. */
export async function launchScientificAttemptV2(ecs: ECSClient,
  store: Pick<ScientificCampaignStoreV2, 'inspectDispatch' | 'inspect' | 'claimLaunch' | 'inspectLaunch' | 'attach'>,
  body: string, stage: ScientificStageV2, attempt: string, executionArn: string, token: string,
  host: ScientificLaunchHostV2, requireHealthyWatchdog: (now: number) => Promise<void>,
  signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000), requirePilotEntrypoint = false) {
  signal.throwIfAborted();
  if (await ecs.config.maxAttempts() !== 1) throw new Error('scientific launch retries must be disabled');
  const work = parseScientificWorkV2(body, stage), trustedHost = { ...host };
  const bound = await store.inspectDispatch(body, stage, attempt);
  const observed = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: bound.dispatch.task_definition }), { abortSignal: signal });
  if (!observed.taskDefinition) throw new Error('scientific task definition unavailable');
  const request = scientificLaunchRequestV2(work, attempt, token, bound.dispatch, bound.digest, trustedHost, observed.taskDefinition, requirePilotEntrypoint);
  await requireHealthyWatchdog(clock()); signal.throwIfAborted();
  const claimed = await store.claimLaunch(body, stage, attempt, executionArn, token);
  if (claimed.dispatchDigest !== bound.digest || claimed.launchToken !== token) throw new Error('scientific launch intent mismatch');
  const snapshot = await store.inspect(work.experiment_id), now = clock();
  const owner = snapshot.state.attempts.find(a => a.id === attempt);
  if (!Number.isSafeInteger(now) || now < 0 || snapshot.state.cancelled || now >= snapshot.state.deadline
    || now >= bound.dispatch.deadline || snapshot.registration.configurationHash !== work.configuration_hash
    || !owner || owner.taskArn || owner.stopped || owner.stage !== stage) throw new Error('scientific launch no longer active');
  await requireHealthyWatchdog(now); signal.throwIfAborted();
  const submissionTime = clock();
  if (!Number.isSafeInteger(submissionTime) || submissionTime < now
    || submissionTime >= bound.dispatch.deadline || submissionTime >= snapshot.state.deadline)
    throw new Error('scientific launch expired before submission');
  // This is the only RunTask submission. Any uncertain outcome retains intent.
  let response;
  try { response = await ecs.send(new RunTaskCommand(request), { abortSignal: signal }); }
  catch (error: any) {
    if (/AccessDenied|Unauthorized/.test(String(error?.name))) throw new Error('AccessDenied: ecs:RunTask');
    throw new Error('scientific launch unconfirmed; reconcile intent, do not resubmit');
  }
  if (response.failures?.length || response.tasks?.length !== 1 || !response.tasks[0].taskArn)
    throw new Error('scientific launch unconfirmed; reconcile intent, do not resubmit');
  const taskArn = response.tasks[0].taskArn;
  signal.throwIfAborted();
  // Reuses independent ARN/startedBy/dispatch-tag checks, including after a
  // cancellation. If metadata is not visible yet, watchdog recovers later.
  await recoverScientificAttachmentV2(ecs, store, work.experiment_id, attempt, taskArn);
  return { taskArn };
}
