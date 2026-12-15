import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { Admission, DurableAdmission } from './durable-execution.js';
import { ArtifactTransport } from './cloud-worker-transports.js';
import { parseScientificBundle } from './scientific-worker.js';
import { estimateEnvelope } from './execution-envelope.js';
import { mediumCalibrationBinding } from './medium-calibration-admission.js';
import { parseMediumInput } from './medium-calibration-route.js';
import { fixedStudyIdentity, parseFixedStudyInput } from './chapter4-fixed-study.js';

/** Called only by an explicitly approved operator. No cloud clients on import.
 * Stages an immutable input and atomically admits budget+metadata+input before
 * starting the dedicated bounded smoke workflow. An uncertain mutation is
 * surfaced for read-only reconciliation, never automatically repeated. */
export async function submitExecution(admission: Admission, input: Uint8Array, revision: string,
  now: number, ledger: DurableAdmission, artifacts: Pick<ArtifactTransport, 'put'>, sfn: SFNClient,
  medium?: { taskDefinitionArn: string }) {
  const cost = estimateEnvelope(admission.envelope, admission.rates, now);
  if (medium) {
    if (fixedStudyIdentity(admission.work.experimentId)) parseFixedStudyInput(input, admission.work);
    else parseMediumInput(input, admission.work, admission.envelope.imageDigest);
    mediumCalibrationBinding(admission, medium.taskDefinitionArn, cost.billableSecondsPerStart);
  } else parseScientificBundle(input, admission.work, revision);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(admission.work.experimentId) || admission.work.taskClass !== 'execution')
    throw new Error('invalid smoke execution name');
  await ledger.requireHealthyWatchdog(now);
  const account = admission.clusterArn.split(':')[4];
  if (!/^[0-9]{12}$/.test(account)) throw new Error('invalid smoke account');
  const stateMachineArn = `arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-execution-smoke`;
  const workflowArn = `arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-execution-smoke:${admission.work.experimentId}`;
  const artifact = await artifacts.put(admission.work, input);
  if (medium) await ledger.registerMediumCalibration(admission, now, { artifact, workflowArn, taskDefinitionArn: medium.taskDefinitionArn });
  else await ledger.register(admission, now, { artifact, workflowArn });
  const response = await sfn.send(new StartExecutionCommand({ stateMachineArn, name: admission.work.experimentId,
    input: JSON.stringify({ experiment_id: admission.work.experimentId, configuration_hash: admission.work.configurationHash }) }));
  if (response.executionArn !== workflowArn) throw new Error('unexpected smoke workflow identity');
  return { executionArn: workflowArn, input: artifact };
}
