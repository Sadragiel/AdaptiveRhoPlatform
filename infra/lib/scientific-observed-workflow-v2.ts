import {scientificWorkflowDefinitionV2} from './scientific-workflow-definition-v2.js';
import {scientificStagesV2,type ScientificStageV2} from './scientific-work-contract-v2.js';

/** Explicit local opt-in; leaves deployed/legacy definition generator unchanged.
 * Callback wait begins BEFORE dispatcher runs, avoiding observer-after-wait
 * deadlock. Dispatcher result is not the callback result; finalizer owns token.
 */
export function scientificObservedWorkflowDefinitionV2(queues:Record<ScientificStageV2,string>,gate:string,dispatcherArn:string) {
 if(!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*$/.test(dispatcherArn))throw Error('pinned dispatcher required');
 const definition=scientificWorkflowDefinitionV2(queues,gate);
 for(const stage of scientificStagesV2){
  const key=`Dispatch${stage[0].toUpperCase()+stage.slice(1)}`,state=definition.States[key];
  const work=state.Parameters.MessageBody;
  state.Resource='arn:aws:states:::lambda:invoke.waitForTaskToken';
  state.Parameters={FunctionName:dispatcherArn,Payload:{work,'executionArn.$':'$$.Execution.Id','enteredTime.$':'$$.State.EnteredTime'}};
 }
 return definition;
}
