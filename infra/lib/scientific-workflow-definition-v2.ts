import { scientificStagesV2, ScientificStageV2 } from './scientific-work-contract-v2.js';
/** All resource strings are trusted IaC values, never runtime/user input. */
export function scientificWorkflowDefinitionV2(queues: Record<ScientificStageV2, string>, gate: string) {
  if (Object.keys(queues).length !== 6 || scientificStagesV2.some(s => !queues[s]) || !gate) throw new Error('missing workflow resources');
  const identity = { schema_version: '2.0.0', 'experiment_id.$': '$.experiment_id', 'configuration_hash.$': '$.configuration_hash' };
  const invoke = (operation: string, request: object) => ({ Type: 'Task', Resource: 'arn:aws:states:::lambda:invoke', TimeoutSeconds: 30,
    Parameters: { FunctionName: gate, Payload: { operation, 'execution_arn.$': '$$.Execution.Id', request } } });
  const states: Record<string, any> = {
    Begin: { Type: 'Task', Resource: 'arn:aws:states:::lambda:invoke', TimeoutSeconds: 30,
      Parameters: { FunctionName: gate, Payload: { operation: 'begin', 'execution_arn.$': '$$.Execution.Id', 'request.$': '$' } },
      OutputPath: '$.Payload', Next: 'DispatchGeneration', Catch: [{ ErrorEquals: ['States.ALL'], ResultPath: null, Next: 'Rejected' }] },
    Cancel: { ...invoke('cancel', identity), ResultPath: null, Next: 'Failed',
      Catch: [{ ErrorEquals: ['States.ALL'], ResultPath: null, Next: 'CancellationUnconfirmed' }] },
    Rejected: { Type: 'Fail', Cause: 'Workflow admission rejected; reconcile binding before retry' },
    Failed: { Type: 'Fail', Cause: 'Scientific stage failed; campaign cancelled; watchdog must confirm STOPPED' },
    CancellationUnconfirmed: { Type: 'Fail', Cause: 'Cancellation unconfirmed; watchdog and operator reconciliation required' },
    Succeeded: { Type: 'Succeed' }
  };
  const title = (s: string) => s[0].toUpperCase() + s.slice(1);
  for (const [i, stage] of scientificStagesV2.entries()) {
    const name = title(stage), dependencies = scientificStagesV2.slice(0, i).map(s => `$.results.${s}`);
    states[`Dispatch${name}`] = { Type: 'Task', Resource: 'arn:aws:states:::sqs:sendMessage.waitForTaskToken', TimeoutSeconds: 900,
      Parameters: { QueueUrl: queues[stage], MessageBody: { ...identity, task_class: stage, 'task_token.$': '$$.Task.Token',
        ...(i ? { 'dependencies.$': `States.Array(${dependencies.join(', ')})` } : { dependencies: [] }) } },
      ResultPath: `$.results.${stage}`, Next: `Verify${name}`,
      Catch: [{ ErrorEquals: ['States.ALL'], ResultPath: null, Next: 'Cancel' }] };
    states[`Verify${name}`] = { ...invoke('verify', { ...identity, stage, 'artifact.$': `$.results.${stage}` }), ResultPath: null,
      Next: i === 5 ? 'Succeeded' : `Dispatch${title(scientificStagesV2[i + 1])}`,
      Catch: [{ ErrorEquals: ['States.ALL'], ResultPath: null, Next: 'Cancel' }] };
  }
  // No implicit dispatch retry: durable admission, not Step Functions, owns the 8-start budget.
  return { StartAt: 'Begin', TimeoutSeconds: 7200, States: states };
}
