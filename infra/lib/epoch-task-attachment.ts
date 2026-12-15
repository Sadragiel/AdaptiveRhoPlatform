import { ECSClient, ListTasksCommand } from '@aws-sdk/client-ecs';
import { DurableAdmission } from './durable-execution.js';
import { EpochResultStore } from './epoch-result-store.js';
import { observeEpochTask } from './epoch-watchdog.js';

/** Recover identity after an uncertain launch/attach, without ever issuing RunTask.
 * Zero/multiple visible tasks are inconclusive, not permission to retry a launch.
 * Attachment does not claim work, release capacity, or declare a healthy cluster. */
export async function reconcileEpochAttachment(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  root: string, token: string, now: number) {
  if (typeof root !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(root)
    || typeof token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)
    || /[\r\n]/.test(root + token) || !Number.isSafeInteger(now) || now < 0)
    throw new Error('invalid attachment identity');
  const dispatch = await store.inspectDispatch(root, token), request = JSON.parse(dispatch.canonical);
  const cluster = request.cluster;
  if (typeof cluster !== 'string' || !/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(cluster)
    || /[\r\n]/.test(cluster)) throw new Error('invalid attachment cluster');
  const slot = await ledger.slot(root, token);
  const arns = new Set<string>();
  if (slot.task_arn !== undefined) arns.add(slot.task_arn);
  else {
    let nextToken: string | undefined;
    const seen = new Set<string>();
    do {
      // startedBy is the only filter; never combine it with desiredStatus.
      const page = await ecs.send(new ListTasksCommand({ cluster, startedBy: token, nextToken }));
      for (const arn of page.taskArns ?? []) arns.add(arn);
      if (arns.size > 1) throw new Error('multiple tasks for epoch token');
      nextToken = page.nextToken;
      if (nextToken) {
        if (seen.has(nextToken)) throw new Error('repeated attachment inventory page');
        seen.add(nextToken);
      }
    } while (nextToken);
  }
  if (arns.size !== 1) throw new Error('epoch task not yet observable');
  const arn = [...arns][0];
  return attachObservedEpochTask(ecs, ledger, store, root, token, cluster, arn, now);
}

/** A RunTask ARN is only a hint until an independent observation proves identity. */
export async function attachObservedEpochTask(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  root: string, token: string, cluster: string, arn: string, now: number) {
  const observation = await observeEpochTask(ecs, ledger, store, cluster, arn, now);
  if (observation.root !== root || observation.token !== token) throw new Error('attachment identity mismatch');
  if (observation.slot.status === 'STOPPED' && observation.task.lastStatus !== 'STOPPED')
    throw new Error('released slot has nonterminal task');
  if (observation.slot.task_arn === undefined) await ledger.attach(root, token, arn);
  return { taskArn: arn, observedStatus: observation.task.lastStatus };
}
