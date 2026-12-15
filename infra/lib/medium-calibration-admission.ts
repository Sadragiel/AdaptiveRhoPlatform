import type { Admission } from './durable-execution.js';
import { monthlyExecutionCap } from './execution-envelope.js';
import { fixedStudyIdentity } from './chapter4-fixed-study.js';

export const MEDIUM_CALIBRATION_STAGE_A = 'medium-calibration-stage-a.1';
export function mediumStopControlIds(env: NodeJS.ProcessEnv = process.env) {
  const retry = env.MEDIUM_STOP_CONTROL_RETRY;
  const witness = env.MEDIUM_STOP_CONTROL_WITNESS;
  for (const id of [retry, witness]) {
    if (id !== undefined && /^v2-medium-a-[0-9]{14}-stop-control$/.exec(id)?.[0] !== id)
      throw new Error('invalid configured stage A stop-control identity');
  }
  if (retry !== undefined && retry === witness) throw new Error('stop-control retry and witness must be distinct');
  return { retry, witness };
}

export function isMediumStopControlWitness(id: string) {
  return id === mediumStopControlIds().witness;
}

export function usesRunningStopControl(id: string) {
  const { retry, witness } = mediumStopControlIds();
  return id === retry || id === witness;
}
export const MEDIUM_STOP_CONTROL_STARTUP_SECONDS = 90;
export const MEDIUM_STOP_CONTROL_RUNNING_SECONDS = 20;
export const MEDIUM_STOP_CONTROL_DEADLINE_SECONDS = MEDIUM_STOP_CONTROL_STARTUP_SECONDS + MEDIUM_STOP_CONTROL_RUNNING_SECONDS;
const executionMonth = (id: string) => id.slice(id.startsWith('v2-medium-s7q-') ? 14 : 12, id.startsWith('v2-medium-s7q-') ? 20 : 18);
const phaseLimits = {
  calibration: { maximumMicroUsd: 300_000, billableSeconds: 240 },
  'stop-control': { maximumMicroUsd: 100_000, billableSeconds: 120 },
} as const;

export function mediumCalibrationPhase(id: string) {
  const match = /^v2-medium-a-[0-9]{14}-(calibration|stop-control)$/.exec(id);
  if (!match || /[\r\n]/.test(id)) throw new Error('invalid stage A admission identity');
  if (usesRunningStopControl(id)) return {
    maximumMicroUsd: phaseLimits['stop-control'].maximumMicroUsd,
    billableSeconds: MEDIUM_STOP_CONTROL_DEADLINE_SECONDS + 60 + 20,
  };
  return match[1] === 'calibration' ? phaseLimits.calibration : phaseLimits['stop-control'];
}

export function mediumCalibrationBinding(admission: Admission, taskDefinitionArn: string, billableSeconds: number) {
  const study = fixedStudyIdentity(admission.work.experimentId);
  const scheduledQualification = study?.mode === 'scheduled-1-2-1' && admission.envelope.taskDeadlineSeconds === 300;
  const phase = study ? { maximumMicroUsd: 100_000, billableSeconds: scheduledQualification ? 380 : 260 }
    : mediumCalibrationPhase(admission.work.experimentId);
  const expectedWorkers = study?.workers ?? 2;
  const account = admission.clusterArn.split(':')[4];
  if (!/^[0-9]{12}$/.test(account) || admission.work.taskClass !== 'execution'
    || executionMonth(admission.work.experimentId) !== admission.month.replace('-', '')
    || !new RegExp(`^arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-worker:[1-9][0-9]*$`).test(taskDefinitionArn)
    || /[\r\n]/.test(taskDefinitionArn) || admission.envelope.maxTaskStarts !== expectedWorkers
    || admission.envelope.maxConcurrentTasks !== expectedWorkers || admission.envelope.maximumMicroUsd > phase.maximumMicroUsd
    || billableSeconds > phase.billableSeconds
    || (usesRunningStopControl(admission.work.experimentId)
      && (admission.envelope.taskDeadlineSeconds !== MEDIUM_STOP_CONTROL_DEADLINE_SECONDS
        || admission.envelope.stopGraceSeconds !== 20))) throw new Error('unreviewed stage A execution envelope');
  return { schemaVersion: MEDIUM_CALIBRATION_STAGE_A, taskDefinitionArn };
}

/** Only the three partition keys needed by the existing four-item admission transaction. */
export function mediumCalibrationAdmissionStatement(account: string, month: string, id: string) {
  const study = fixedStudyIdentity(id);
  if (!study) mediumCalibrationPhase(id);
  if (!/^[0-9]{12}$/.test(account) || account.length !== 12 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
    || month.length !== 7 || executionMonth(id) !== month.replace('-', '')) throw new Error('invalid stage A policy scope');
  return {
    Sid: study?.mode ? `AdmitPhasedStudy${study.bits}${study.mode === 'static-2' ? 'Static' : 'Scheduled'}` :
      study ? `AdmitFixedStudy${study.bits}Bits${study.workers}Workers` :
      id.endsWith('-calibration') ? 'AdmitMediumCalibrationTransaction' : 'AdmitMediumStopControlTransaction',
    Effect: 'Allow', Action: ['dynamodb:PutItem', 'dynamodb:UpdateItem'],
    Resource: `arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,
    Condition: {
      StringEquals: { 'aws:RequestedRegion': 'us-east-1', 'dynamodb:EnclosingOperation': 'TransactWriteItems' },
      Null: { 'dynamodb:LeadingKeys': 'false' },
      'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [`MONTH#${month}`, `ADMISSION#${id}`, `EXPERIMENT#${id}`] },
    },
  };
}

export function mediumCalibrationLedgerCondition(row: Record<string, unknown> | undefined, amount: number) {
  if (typeof row?.cap_micro_usd !== 'number') throw new Error('explicit monthly ledger cap required for stage A');
  const cap = monthlyExecutionCap(row.cap_micro_usd);
  const observed = row.reserved_micro_usd;
  if (typeof observed !== 'number' || !Number.isSafeInteger(observed) || observed < 0
    || !Number.isSafeInteger(amount) || amount < 1 || observed + amount > cap)
    throw new Error('insufficient monthly ledger headroom for stage A');

  return {
    ConditionExpression: 'cap_micro_usd = :cap AND reserved_micro_usd BETWEEN :observed AND :remaining',
    ExpressionAttributeValues: { ':cap': cap, ':observed': observed, ':remaining': cap - amount, ':amount': amount },
  };
}
