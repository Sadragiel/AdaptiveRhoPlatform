// Transport-independent watchdog. AWS port and scheduling are pending 14A work.
export interface ExperimentScope { experimentId: string; clusterArn: string; configurationHash: string }
export interface ObservedTask extends ExperimentScope {
  taskArn: string; status: 'RUNNING' | 'PENDING' | 'STOPPED';
  createdEpochSeconds: number;
}
export interface WatchdogRecord extends ExperimentScope {
  cancelled: boolean; deadlineEpochSeconds: number; taskDeadlineSeconds: number;
  stopGraceSeconds: number; stopRequestedAt: Record<string, number>;
}
export interface WatchdogPort {
  // Implementations MUST atomically latch the stop state before any StopTask call.
  // Launch/retry/scaling admission MUST observe that same durable latch.
  latchStop(scope: ExperimentScope): Promise<void>;
  // Return ALL pages. A partial/failed inventory must reject, never return [].
  listAllTasks(scope: ExperimentScope): Promise<ObservedTask[]>;
  // Record intent durably before API call; repeats after crash are expected.
  recordStopIntent(scope: ExperimentScope, taskArn: string, now: number): Promise<void>;
  stopTask(clusterArn: string, taskArn: string): Promise<void>;
}

export async function enforceStop(record: WatchdogRecord, now: number, port: WatchdogPort) {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(record.deadlineEpochSeconds)
    || record.deadlineEpochSeconds < 0 || !Number.isSafeInteger(record.taskDeadlineSeconds)
    || record.taskDeadlineSeconds < 1 || record.taskDeadlineSeconds > 600
    || !Number.isSafeInteger(record.stopGraceSeconds) || record.stopGraceSeconds < 1
    || record.stopGraceSeconds > 120 || typeof record.cancelled !== 'boolean'
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.experimentId)
    || !/^sha256:[a-f0-9]{64}$/.test(record.configurationHash)
    || !/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(record.clusterArn))
    throw new Error('invalid watchdog record');
  for (const value of Object.values(record.stopRequestedAt))
    if (!Number.isSafeInteger(value) || value < 0 || value > now) throw new Error('invalid stop intent time');
  const globallyStopped = record.cancelled || now >= record.deadlineEpochSeconds;
  if (globallyStopped) await port.latchStop(record);
  const tasks = await port.listAllTasks(record);
  const owned = tasks.filter(t => t.experimentId === record.experimentId && t.clusterArn === record.clusterArn
    && t.configurationHash === record.configurationHash && t.status !== 'STOPPED');
  const ids = new Set<string>();
  for (const task of owned) {
    if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:task\/adaptive-rho-dev-execution\/[a-f0-9]{32}$/.test(task.taskArn)
      || task.taskArn.split(':')[4] !== record.clusterArn.split(':')[4]
      || !Number.isSafeInteger(task.createdEpochSeconds) || task.createdEpochSeconds < 0
      || task.createdEpochSeconds > now || ids.has(task.taskArn)) throw new Error('invalid task inventory');
    ids.add(task.taskArn);
  }
  const overdue = owned.some(t => now - t.createdEpochSeconds >= record.taskDeadlineSeconds);
  // A task deadline stops the whole experiment, including future retries.
  if (overdue && !globallyStopped) await port.latchStop(record);
  const stopped: string[] = [], failed: string[] = [], graceExceeded: string[] = [];
  if (globallyStopped || overdue) for (const task of owned) {
    const prior = record.stopRequestedAt[task.taskArn];
    if (prior !== undefined && now - prior >= record.stopGraceSeconds) graceExceeded.push(task.taskArn);
    try {
      if (prior === undefined) await port.recordStopIntent(record, task.taskArn, now);
      await port.stopTask(record.clusterArn, task.taskArn);
      stopped.push(task.taskArn);
    } catch { failed.push(task.taskArn); } // do not abandon other owned tasks; report failure, never success.
  }
  return { stopLatched: globallyStopped || overdue, stopRequested: stopped, failed, graceExceeded,
    // StopTask acceptance is not proof the tasks stopped or charges ended.
    confirmedStopped: owned.length === 0 && (globallyStopped || overdue) };
}
