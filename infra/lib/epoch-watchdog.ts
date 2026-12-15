import { ECSClient, DescribeTasksCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import { DurableAdmission, watchdogTick } from './durable-execution.js';
import { EpochResultStore } from './epoch-result-store.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

/** One heartbeat only after the complete mixed inventory reconciles successfully. */
export async function epochWatchdogTick(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  cluster: string, now: number) {
  return watchdogTick(ecs, ledger, cluster, now,
    arn => reconcileEpochTask(ecs, ledger, store, cluster, arn, now));
}

/** Shared read-only provenance check; observation alone does not authorize launch. */
export async function observeEpochTask(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  cluster: string, taskArn: string, now: number) {
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(cluster) || /[\r\n]/.test(cluster)
    || !Number.isSafeInteger(now) || now < 0 || typeof taskArn !== 'string'
    || !taskArn.startsWith(cluster.replace(':cluster/', ':task/') + '/') || !/\/[a-f0-9]{32}$/.test(taskArn) || /[\r\n]/.test(taskArn))
    throw new Error('invalid watchdog task scope');
  const response = await ecs.send(new DescribeTasksCommand({ cluster, tasks: [taskArn], include: ['TAGS'] }));
  const task = response.tasks?.[0];
  if (response.failures?.length || response.tasks?.length !== 1 || task?.taskArn !== taskArn || task.clusterArn !== cluster)
    throw new Error('incomplete epoch task observation');
  const tags: Record<string, string> = {};
  for (const tag of task.tags ?? []) {
    if (!tag.key || typeof tag.value !== 'string' || Object.hasOwn(tags, tag.key)) throw new Error('ambiguous task tags');
    tags[tag.key] = tag.value;
  }
  // Root tags preserve original cost accounting; target tags identify scientific work.
  const root = tags.ExperimentId, token = tags.LaunchToken;
  const e = await store.inspectionExpectation(root, token), p = parseEpochWorkPlan(e.canonicalPlan, e.wireHash);
  const dispatch = await store.inspectDispatch(root, token), request = JSON.parse(dispatch.canonical);
  const state = await ledger.inspect(root), slot = await ledger.slot(root, token), a = state.admission;
  if (a.clusterArn !== cluster || a.work.configurationHash !== tags.ConfigurationHash || state.envelope_hash !== tags.EnvelopeHash
    || tags.EpochId !== p.epoch_id || tags.EpochExperimentId !== p.experiment_id || tags.EpochConfigurationHash !== p.configuration_hash
    || tags.WirePlanHash !== e.wireHash || tags.DispatchHash !== dispatch.sha256 || task.startedBy !== token
    || task.taskDefinitionArn !== request.task_definition || request.cluster !== cluster
    || !Number.isSafeInteger(request.deadline) || request.deadline < 1 || request.deadline > a.deadline
    || !Number.isSafeInteger(a.deadline) || a.deadline !== p.deadline_unix_seconds || typeof state.cancelled !== 'boolean'
    || !Number.isSafeInteger(a.envelope.stopGraceSeconds) || a.envelope.stopGraceSeconds < 1 || a.envelope.stopGraceSeconds > 120
    || !Number.isSafeInteger(a.envelope.taskDeadlineSeconds) || a.envelope.taskDeadlineSeconds < 1 || a.envelope.taskDeadlineSeconds > 600
    || a.envelope.imageDigest !== e.imageDigest || slot.version !== '14B.epoch-slot.1' || slot.token !== token
    || slot.envelope_hash !== state.envelope_hash || slot.wire_plan_hash !== e.wireHash || slot.partition_index !== e.partitionIndex
    || slot.experiment_id !== p.experiment_id || slot.configuration_hash !== p.configuration_hash
    || (slot.task_arn !== undefined && slot.task_arn !== taskArn) || (slot.status === 'STOPPED' && slot.task_arn !== taskArn)
    || !['RESERVED', 'STOPPED'].includes(slot.status))
    throw new Error('epoch task provenance mismatch');
  return { task, root, token, e, p, request, state, slot, a };
}

/** Reconcile one inventoried task; inventory owns the aggregate health decision. */
export async function reconcileEpochTask(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  cluster: string, taskArn: string, now: number) {
  const { task, root, token, e, p, request, state, slot, a } = await observeEpochTask(ecs, ledger, store, cluster, taskArn, now);
  if (task.lastStatus === 'STOPPED') {
    if (slot.status !== 'STOPPED') {
      // Reconcile a lost RunTask/attach response only after full provenance checks.
      await ledger.attach(root, token, taskArn);
      await ledger.releaseStopped(root, token, taskArn);
    }
    return 'STOPPED' as const;
  }
  if (slot.status === 'STOPPED') throw new Error('released slot has nonterminal task');
  const created = task.createdAt?.getTime();
  if (!Number.isFinite(created) || created! > now * 1000 || created! < 0) throw new Error('invalid task creation time');
  const current = state.epoch_current?.campaign === p.campaign_id && state.epoch_current?.wire_hash === e.wireHash;
  const cancelled = state.cancelled || await ledger.externallyCancelled(root);
  if (!current || cancelled || now >= request.deadline || now >= a.deadline
    || now * 1000 - created! >= a.envelope.taskDeadlineSeconds * 1000) {
    // A stale epoch must not cancel the new epoch's root admission.
    if (cancelled && !state.cancelled) await ledger.latch(root);
    const requestedAt = await ledger.stopIntent(root, taskArn, now);
    await ecs.send(new StopTaskCommand({ cluster, task: taskArn, reason: 'Adaptive Rho epoch watchdog stop' }));
    if (now - requestedAt > a.envelope.stopGraceSeconds) throw new Error('epoch task stop grace exceeded');
    return 'STOP_REQUESTED' as const;
  }
  return 'ACTIVE' as const;
}
