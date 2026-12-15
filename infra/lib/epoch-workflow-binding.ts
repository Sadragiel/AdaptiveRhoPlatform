import { DynamoDBDocumentClient, TransactGetCommand } from '@aws-sdk/lib-dynamodb';
import { EpochPlanRegistry } from './epoch-plan-registry.js';
import { EpochTransition } from './epoch-transition.js';
import { parseEpochWorkPlan, serializeEpochWorkPlan } from './epoch-work-plan.js';
import { contentHash, parseWorkMessage } from './cloud-worker-contract.js';

/** Read-only binding inspection, NOT callback authority. Never returns the token.
 * The target configuration may differ from the original workflow configuration. */
export async function inspectEpochWorkflowBinding(doc: DynamoDBDocumentClient, table: string,
  registry: Pick<EpochPlanRegistry, 'inspect'>, transition: Pick<EpochTransition, 'inspect'>,
  canonicalPlan: string, wire: string, now: number) {
  const plan = parseEpochWorkPlan(canonicalPlan, wire);
  if (!/^[A-Za-z0-9_.-]{3,255}$/.test(table) || /[\r\n]/.test(table)
    || !Number.isSafeInteger(now) || now < 0 || now >= plan.deadline_unix_seconds)
    throw new Error('invalid workflow binding scope or time');
  const binding = await registry.inspect(plan.campaign_id);
  const active = await transition.inspect(plan.campaign_id);
  if (serializeEpochWorkPlan(active.target) !== canonicalPlan) throw new Error('workflow target changed');
  const initial = parseEpochWorkPlan(binding.prepared.canonical_plan, binding.prepared.wire_plan_hash);
  const root = binding.rootAdmissionId;
  if (root !== initial.experiment_id || initial.campaign_id !== plan.campaign_id)
    throw new Error('workflow initial binding mismatch');
  const keys = [{ pk: `ADMISSION#${root}`, sk: 'STATE' },
    { pk: `EXPERIMENT#${root}`, sk: 'METADATA' }, { pk: `CALLBACK#${root}`, sk: 'EXECUTION' }];
  const response = await doc.send(new TransactGetCommand({ TransactItems: keys.map(Key => ({ Get: { TableName: table, Key } })) }));
  if (response.Responses?.length !== 3) throw new Error('incomplete workflow binding snapshot');
  const [state, metadata, callback] = response.Responses.map(r => r.Item);
  if (!state || state.kind !== 'ADMISSION' || state.cancelled !== false
    || state.epoch_current?.campaign !== plan.campaign_id || state.epoch_current?.epoch_id !== plan.epoch_id
    || state.epoch_current?.experiment_id !== plan.experiment_id || state.epoch_current?.wire_hash !== wire
    || state.envelope_hash !== binding.prepared.envelope_hash
    || state.admission?.deadline !== plan.deadline_unix_seconds
    || state.admission?.work?.experimentId !== root || state.admission?.work?.taskClass !== 'execution'
    || state.admission?.work?.configurationHash !== initial.configuration_hash)
    throw new Error('workflow admission mismatch');
  if (metadata?.status !== 'EXECUTION_QUEUED' || metadata.configuration_hash !== initial.configuration_hash
    || typeof metadata.execution_arn !== 'string' || /[\r\n]/.test(metadata.execution_arn)
    || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-[a-z-]+:[A-Za-z0-9._-]+$/.test(metadata.execution_arn)
    || callback?.configuration_hash !== initial.configuration_hash || callback.delivered !== false
    || (callback.failed !== undefined && callback.failed !== false)) throw new Error('workflow callback unavailable');
  const message = parseWorkMessage(JSON.stringify({ schema_version: '1.0.0', task_class: 'execution',
    experiment_id: root, task_token: callback.task_token,
    input: { experiment_id: root, configuration_hash: initial.configuration_hash } }), 'execution');
  return Object.freeze({ schema_version: '14B.workflow-binding.1' as const,
    root, workflowConfigurationHash: initial.configuration_hash, executionArn: metadata.execution_arn as string,
    callbackTokenHash: contentHash(Buffer.from(message.taskToken)), campaign: plan.campaign_id,
    epoch: plan.epoch_id, experiment: plan.experiment_id, configurationHash: plan.configuration_hash, wire });
}
