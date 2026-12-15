import {scientificObservedWorkflowDefinitionV2} from './scientific-observed-workflow-v2.js';
import type {ScientificStageV2} from './scientific-work-contract-v2.js';

/** OFFLINE explicit opt-in only. Does not change the legacy/deployed builder.
 * The separately installed adaptive launch host owns admission/controller start;
 * the completion host returns BOTH durably accepted artifacts through one token.
 * No legacy execution or reduction task is reachable in this graph. The only
 * retry is a bounded retry of the idempotent Lambda service invocation before
 * the launch handler accepts the task token. Campaign mutations are not retried.
 */
export function scientificAdaptiveWorkflowDefinitionV2(queues:Record<ScientificStageV2,string>,gate:string,dispatcherArn:string,
 adaptive:{launchArn:string;completionGateArn:string;executionTimeoutSeconds:number}){
 if(!adaptive||Object.keys(adaptive).sort().join('|')!=='completionGateArn|executionTimeoutSeconds|launchArn'||
  !Number.isSafeInteger(adaptive.executionTimeoutSeconds)||adaptive.executionTimeoutSeconds<60||adaptive.executionTimeoutSeconds>3600)
  throw Error('unbounded adaptive workflow tail');
 const account=dispatcherArn.split(':')[4];
 for(const[name,arn]of [['launch',adaptive.launchArn],['completion',adaptive.completionGateArn]])
  if(typeof arn!=='string'||!new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${name}:[1-9][0-9]*$`).test(arn)||/[\r\n]/.test(arn))
   throw Error('qualified same-account adaptive workflow function required');
 const definition=scientificObservedWorkflowDefinitionV2(queues,gate,dispatcherArn),states=definition.States,old=states.DispatchExecution;
 states.DispatchExecution={...old,TimeoutSeconds:adaptive.executionTimeoutSeconds,Parameters:{...old.Parameters,FunctionName:adaptive.launchArn},ResultPath:'$.adaptivePair',Next:'VerifyAdaptivePair',Retry:[{
  ErrorEquals:['Lambda.ServiceException','Lambda.AWSLambdaException','Lambda.SdkClientException','Lambda.TooManyRequestsException'],
  IntervalSeconds:2,BackoffRate:2,MaxAttempts:3,
 }]};
 for(const key of ['VerifyExecution','DispatchReduction','VerifyReduction'])delete states[key];
 states.VerifyAdaptivePair={Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:30,
  Parameters:{FunctionName:adaptive.completionGateArn,Payload:{operation:'verify-adaptive-pair','executionArn.$':'$$.Execution.Id','output.$':'$.adaptivePair'}},
  ResultSelector:{'schemaVersion.$':'$.Payload.schemaVersion','verified.$':'$.Payload.verified','completionHash.$':'$.Payload.completionHash'},
  ResultPath:'$.adaptiveVerification',Next:'CheckAdaptivePair',Catch:[{ErrorEquals:['States.ALL'],ResultPath:null,Next:'Cancel'}]};
 states.CheckAdaptivePair={Type:'Choice',Choices:[{And:[{Variable:'$.adaptiveVerification.schemaVersion',StringEquals:'14B.adaptive-parent-tail.1'},
  {Variable:'$.adaptiveVerification.verified',BooleanEquals:true},{Variable:'$.adaptiveVerification.completionHash',StringEqualsPath:'$.adaptivePair.completionHash'}],Next:'InstallAdaptivePair'}],Default:'Cancel'};
 states.InstallAdaptivePair={Type:'Pass',Parameters:{'schema_version.$':'$.schema_version','experiment_id.$':'$.experiment_id','configuration_hash.$':'$.configuration_hash',results:{
  'generation.$':'$.results.generation','evaluation.$':'$.results.evaluation','training.$':'$.results.training','selection.$':'$.results.selection',
  'execution.$':'$.adaptivePair.execution','reduction.$':'$.adaptivePair.reduction'}},Next:'Succeeded'};
 return definition;
}
