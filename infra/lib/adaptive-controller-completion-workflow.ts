import {adaptiveControllerWorkflow} from './adaptive-controller-workflow.js';
import type {AdaptiveControllerScope} from './adaptive-controller-scope.js';

/** Opt-in finite composition. The bearer work stays only in the original
 * STANDARD execution input and one trusted completion invocation; tick outputs,
 * immutable S3 registry and logs must not echo it. No Retry/redrive or resend. */
export function adaptiveControllerCompletionWorkflow(scope:AdaptiveControllerScope,scopeHash:string,
 schedule:Parameters<typeof adaptiveControllerWorkflow>[2],completion:{functionArn:string;parentCampaign:string;timeoutSeconds:number}){
 const base=adaptiveControllerWorkflow(scope,scopeHash,schedule),account=scope.runtime.cluster.split(':')[4],
  match=typeof completion.functionArn==='string'?new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-completion:([1-9][0-9]{0,8})$`).exec(completion.functionArn):null;
 if(Object.keys(completion).sort().join('|')!=='functionArn|parentCampaign|timeoutSeconds'||!match||/[\r\n]/.test(completion.functionArn)||
  typeof completion.parentCampaign!=='string'||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(completion.parentCampaign)||/[\r\n]/.test(completion.parentCampaign)||
  !Number.isSafeInteger(completion.timeoutSeconds)||completion.timeoutSeconds<2||completion.timeoutSeconds>125||
  scope.maximumTicks*schedule.taskTimeoutSeconds+(scope.maximumTicks-1)*schedule.intervalSeconds+completion.timeoutSeconds>schedule.workflowTimeoutSeconds)
  throw Error('unbounded adaptive completion workflow');
 const expr=(s:string)=>`{% ${s} %}`,states=structuredClone(base.definition.States);
 for(const state of Object.values(states))if(state.Type==='Choice')for(const choice of state.Choices)if(choice.Next==='Completed')choice.Next='CompleteAdaptive';
 states.CompleteAdaptive={Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:completion.timeoutSeconds,
  Arguments:{FunctionName:expr(`($assert($states.context.Execution.Id = ${JSON.stringify(scope.executionArn)},"Execution scope"); $assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0,"Redrive forbidden"); $assert($states.context.State.RetryCount = 0,"Retry forbidden"); $assert($floor($millis()/1000) < ${scope.deadline},"Deadline expired"); ${JSON.stringify(completion.functionArn)})`),InvocationType:'RequestResponse',
   Payload:{operation:'complete',executionArn:expr('$states.context.Execution.Id'),
    work:expr(`($assert($states.context.Execution.Input.work.experiment_id = ${JSON.stringify(completion.parentCampaign)},"Parent scope"); $assert($type($states.context.Execution.Input.work.task_token) = "string","Completion capability absent"); $states.context.Execution.Input.work)`)}},
  Output:expr(`($assert($states.result.ExecutedVersion = "${match[1]}","Completion version"); $assert($states.result.Payload.schemaVersion = "14B.adaptive-host-completed.1" and $states.result.Payload.experimentId = ${JSON.stringify(completion.parentCampaign)} and $states.result.Payload.callbackAcknowledged = true,"Completion result"); $assert($type($states.result.Payload.completionHash) = "string" and $length($states.result.Payload.completionHash) = 71 and $exists($match($states.result.Payload.completionHash,/^sha256:[a-f0-9]{64}$/)),"Completion hash"); {"schemaVersion":"14B.adaptive-controller-completed.1","experimentId":$states.result.Payload.experimentId,"completionHash":$states.result.Payload.completionHash,"callbackAcknowledged":true})`),
  Next:'Completed',Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'NeedsAttention'}]};
 return {definition:{...base.definition,States:states},bounds:{...base.bounds,maximumInvocations:base.bounds.maximumInvocations+1,
  maximumTransitions:base.bounds.maximumTransitions+2,completionInvocations:1,completionTimeoutSeconds:completion.timeoutSeconds,
  requiresOriginalWorkInput:true,requiresExecutionDataLoggingDisabled:true}};
}
