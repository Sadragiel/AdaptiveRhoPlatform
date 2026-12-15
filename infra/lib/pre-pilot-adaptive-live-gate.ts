import assert from 'node:assert/strict';

export interface PrePilotAdaptiveLiveInput {
  executionResourceIds:string[];
  parentDefinition:unknown;
  reservedConcurrency:Record<'controller'|'gateway'|'watchdog'|'completion'|'launch',number|null>;
  expectedLaunchArn:string;
  expectedCompletionArn:string;
}

/** Pure fail-closed classification. This is not an AWS inspector or launch
 * authority; callers must supply fresh, complete readbacks. */
export function reviewPrePilotAdaptiveLive(input:PrePilotAdaptiveLiveInput){
  assert.deepEqual(Object.keys(input).sort(),[
    'executionResourceIds','expectedCompletionArn','expectedLaunchArn','parentDefinition','reservedConcurrency'
  ].sort());
  assert(Array.isArray(input.executionResourceIds));
  assert.equal(new Set(input.executionResourceIds).size,input.executionResourceIds.length);
  assert.match(input.expectedLaunchArn,/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*$/);
  assert.match(input.expectedCompletionArn,/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-adaptive-completion:[1-9][0-9]*$/);
  const definition=typeof input.parentDefinition==='string'?JSON.parse(input.parentDefinition):structuredClone(input.parentDefinition) as any;
  assert(definition&&typeof definition==='object'&&definition.States);
  const blockers:string[]=[];
  for(const id of ['AdaptiveLaunchFunction','AdaptiveControllerWorkflow'])
    if(!input.executionResourceIds.includes(id))blockers.push(`missing:${id}`);
  for(const [kind,value] of Object.entries(input.reservedConcurrency)){
    if(!Number.isSafeInteger(value)||Number(value)<1)blockers.push(`disabled-concurrency:${kind}`);
  }
  const states=definition.States,dispatch=states.DispatchExecution;
  if(dispatch?.Parameters?.FunctionName!==input.expectedLaunchArn)blockers.push('parent:not-bound-to-adaptive-launch');
  if(!states.VerifyAdaptivePair||states.VerifyAdaptivePair?.Parameters?.FunctionName!==input.expectedCompletionArn)
    blockers.push('parent:not-bound-to-adaptive-completion');
  for(const legacy of ['VerifyExecution','DispatchReduction','VerifyReduction'])
    if(states[legacy])blockers.push(`parent:legacy-tail-reachable:${legacy}`);
  const ready=blockers.length===0;
  return Object.freeze({schemaVersion:'pre-pilot-adaptive-live-gate.1' as const,ready,blockers,
    technicalAcceptanceRequired:true as const,pilotLaunchAuthorized:false as const});
}
