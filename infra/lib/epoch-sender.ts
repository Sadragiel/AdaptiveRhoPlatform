import { ECSClient, DescribeTaskDefinitionCommand, RunTaskCommand } from '@aws-sdk/client-ecs';
import { DurableAdmission, LaunchConfig } from './durable-execution.js';
import { EpochResultStore } from './epoch-result-store.js';
import { epochRunTaskRequest } from './epoch-run-task-request.js';
import { verifyEpochTaskDefinition } from './epoch-task-definition.js';
import { attachObservedEpochTask } from './epoch-task-attachment.js';

/** Internal sender; caller provides independently approved definition hash and a
 * standard ECS client with maxAttempts1 and bounded transport timeouts. Not wired
 * into production. Failure after claim always requires observation, not resend. */
export async function sendEpochTask(ecs: ECSClient, ledger: DurableAdmission, store: EpochResultStore,
  root: string, token: string, config: LaunchConfig, approvedDefinitionHash: string, now: () => number) {
  if (await ecs.config.maxAttempts() !== 1) throw new Error('epoch sender requires one SDK attempt');
  const c = { ...config, subnetIds: [...config.subnetIds] };
  const e = await store.inspectionExpectation(root, token), input = await store.inspectInput(root, token);
  const dispatch = await store.inspectDispatch(root, token);
  const d = JSON.parse(dispatch.canonical);
  const currentRequest = async () => {
    const state = await ledger.inspect(root), slot = await ledger.slot(root, token);
    if (state.cancelled || slot.task_arn !== undefined || slot.version !== '14B.epoch-slot.1'
      || await ledger.externallyCancelled(root)) throw new Error('epoch send no longer permitted');
    return epochRunTaskRequest(dispatch.canonical, e, input, state.admission, slot as any, c, now());
  };
  await currentRequest(); // scope check before ECS I/O
  const response = await ecs.send(new DescribeTaskDefinitionCommand({ taskDefinition: c.taskDefinitionArn }));
  if (!response.taskDefinition) throw new Error('epoch definition unavailable');
  const definitionHash = verifyEpochTaskDefinition(response.taskDefinition, approvedDefinitionHash, d);
  const request = await currentRequest(), canonical = JSON.stringify(request);
  await store.claimDispatch(root, token, dispatch.canonical, canonical, definitionHash, now());
  // Claim success is not permission to ignore cancellation or elapsed time during I/O.
  await store.pinDispatch(root, token, dispatch.canonical, now());
  if (JSON.stringify(await currentRequest()) !== canonical) throw new Error('epoch request changed after claim');
  let result;
  try { result = await ecs.send(new RunTaskCommand(JSON.parse(canonical))); }
  catch { throw new Error('epoch send uncertain; reconcile only, never resend'); }
  if (result.failures?.length || result.tasks?.length !== 1 || !result.tasks[0].taskArn)
    throw new Error('epoch send failed or uncertain; reconcile only, never resend');
  // A successful response is not independent provenance; do not attach it blindly.
  return attachObservedEpochTask(ecs, ledger, store, root, token, d.cluster, result.tasks[0].taskArn, now());
}
