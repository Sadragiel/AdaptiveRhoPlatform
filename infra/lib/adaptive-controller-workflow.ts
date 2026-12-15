import {parseAdaptiveControllerScope,type AdaptiveControllerScope} from './adaptive-controller-scope.js';

/** Offline ASL builder, no CDK/AWS clients. Fully unrolled finite graph: no loop,
 * retry/redrive, caller-selected function, funding, RunTask or direct mutation.
 * STANDARD type and role/invocation permissions belong to later opt-in IaC. */
export function adaptiveControllerWorkflow(scope:AdaptiveControllerScope,scopeHash:string,options:{intervalSeconds:number;taskTimeoutSeconds:number;workflowTimeoutSeconds:number}){
 scope=parseAdaptiveControllerScope(Buffer.from(JSON.stringify(scope)),scopeHash);
 if(Object.keys(options).sort().join('|')!=='intervalSeconds|taskTimeoutSeconds|workflowTimeoutSeconds'||
  !Number.isSafeInteger(options.intervalSeconds)||options.intervalSeconds<1||options.intervalSeconds>30||
  !Number.isSafeInteger(options.taskTimeoutSeconds)||options.taskTimeoutSeconds<2||options.taskTimeoutSeconds>125||
  !Number.isSafeInteger(options.workflowTimeoutSeconds)||options.workflowTimeoutSeconds<options.taskTimeoutSeconds||options.workflowTimeoutSeconds>3600)
  throw Error('unbounded adaptive scheduler');
 const expr=(x:string)=>`{% ${x} %}`,states:Record<string,any>={};
 for(let sequence=0;sequence<scope.maximumTicks;sequence++){
  const current='Tick'+sequence,choose='Inspect'+sequence,wait='Wait'+sequence;
  const gate=`($assert($states.context.Execution.Id = ${JSON.stringify(scope.executionArn)},"Execution scope"); $assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0,"Redrive forbidden"); $assert($states.context.State.RetryCount = 0,"Retry forbidden"); $assert($floor($millis()/1000) < ${scope.deadline},"Deadline expired"); ${JSON.stringify(scope.functionArn)})`;
  states[current]={Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:options.taskTimeoutSeconds,
   Arguments:{FunctionName:expr(gate),InvocationType:'RequestResponse',Payload:{schemaVersion:'14B.adaptive-tick-request.1',executionArn:expr('$states.context.Execution.Id'),sequence}},
   Output:expr(`($assert($states.result.ExecutedVersion = "${scope.functionVersion}","Controller version"); $assert($states.result.Payload.schemaVersion = "14B.adaptive-tick-result.1" and $states.result.Payload.campaign = ${JSON.stringify(scope.campaign)} and $states.result.Payload.sequence = ${sequence},"Controller identity"); $assert($states.result.Payload.costEvidenceHash = ${JSON.stringify(scope.cost.evidenceHash)} and $states.result.Payload.reservationIsBilledCost = false and $states.result.Payload.estimatedCostMicroUsd >= 0 and $states.result.Payload.estimatedCostMicroUsd <= ${scope.cost.maximumMicroUsd},"Controller cost"); $states.result.Payload)`),
   Next:choose,Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'NeedsAttention'}]};
  states[choose]={Type:'Choice',Choices:[{Condition:expr('$states.input.status = "completed"'),Next:'Completed'},
   ...(sequence+1<scope.maximumTicks?[{Condition:expr('$states.input.status in ["progress","draining"]'),Next:wait}]:[])],Default:'NeedsAttention'};
  if(sequence+1<scope.maximumTicks)states[wait]={Type:'Wait',Seconds:options.intervalSeconds,Next:'Tick'+(sequence+1)};
 }
 states.Completed={Type:'Succeed'};states.NeedsAttention={Type:'Fail',Error:'AdaptiveControllerNeedsAttention',Cause:'Bound reached or result uncertain; inspect durable state, no automatic retry'};
 return {definition:{QueryLanguage:'JSONata',StartAt:'Tick0',TimeoutSeconds:options.workflowTimeoutSeconds,States:states},
  bounds:{maximumInvocations:scope.maximumTicks,maximumTransitions:3*scope.maximumTicks,maximumWaitSeconds:(scope.maximumTicks-1)*options.intervalSeconds,
   taskTimeoutSeconds:options.taskTimeoutSeconds,workflowTimeoutSeconds:options.workflowTimeoutSeconds,requiresIndependentWatchdog:true,launchAuthorized:false}};
}
