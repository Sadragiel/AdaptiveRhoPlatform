
import assert from 'node:assert/strict';
import test from 'node:test';
import {scientificAdaptiveWorkflowDefinitionV2} from '../lib/scientific-adaptive-workflow-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {scientificObserverWorkflowV2} from '../lib/scientific-observer-workflow-v2.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import {reviewTechnicalE2eWorkflowCalls} from '../lib/technical-e2e-workflow-bindings.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';

const account='000000000000', name=(role:string)=>`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-${role}`;
const pins={gate:name('scientific-v2-gate'),dispatcher:name('scientific-dispatcher:6'),launch:name('adaptive-launch:78'),
 completion:name('adaptive-completion:40'),scientificController:name('scientific-controller:54'),scientificObserver:name('scientific-observer:53'),
 scientificFinalizer:name('scientific-finalizer:53'),adaptiveController:name('adaptive-controller:40'),maximumTicks:2};
const queues=Object.fromEntries(scientificStagesV2.map(s=>[s,s+'-queue'])) as Record<(typeof scientificStagesV2)[number],string>;
function fixture(){
 const task=(target:string)=>({Type:'Task',Resource:'arn:aws:states:::lambda:invoke',
  Arguments:{FunctionName:JSON.stringify(target),InvocationType:'RequestResponse'},
  Output:`{% $assert($states.result.ExecutedVersion = "${target.split(':').at(-1)}") %}`});
 return {parent:scientificAdaptiveWorkflowDefinitionV2(queues,pins.gate,pins.dispatcher,{launchArn:pins.launch,completionGateArn:pins.completion,executionTimeoutSeconds:1200}),
  observer:scientificObserverWorkflowV2(pins.scientificObserver), launch:scientificLaunchWorkflowV2(pins.scientificController),
  companion:finalizerCompanionDefinitionV2({campaignId:'v2-example',configurationHash:'sha256:'+'a'.repeat(64),functionArn:pins.scientificFinalizer}),
  adaptive:{States:{Tick0:task(pins.adaptiveController),Tick1:task(pins.adaptiveController),CompleteAdaptive:task(pins.completion)}}};
}
test('dependency inventory detects stale completion, stale ticks, wrong callback transport and additional tasks',()=>{
 const expected=reviewTechnicalE2eWorkflowCalls(fixture(),pins);
 assert.equal(expected.length,32);
 const wrong=fixture();
 wrong.parent.States.VerifyAdaptivePair.Parameters.FunctionName=name('adaptive-completion:2');
 assert.throws(()=>reviewTechnicalE2eWorkflowCalls(wrong,pins),/parent.VerifyAdaptivePair function version drift/);
 wrong.parent.States.VerifyAdaptivePair.Parameters.FunctionName=pins.completion;
 wrong.adaptive.States.Tick1.Arguments.FunctionName=JSON.stringify(name('adaptive-controller:39'));
 assert.throws(()=>reviewTechnicalE2eWorkflowCalls(wrong,pins),/adaptive.Tick1 function version drift/);
 wrong.adaptive.States.Tick1.Arguments.FunctionName=JSON.stringify(pins.adaptiveController);
 wrong.parent.States.DispatchExecution.Resource='arn:aws:states:::lambda:invoke';
 assert.throws(()=>reviewTechnicalE2eWorkflowCalls(wrong,pins),/parent.DispatchExecution service integration drift/);
 const response=fixture();
 response.adaptive.States.CompleteAdaptive.Output=response.adaptive.States.CompleteAdaptive.Output.replace('"40"','"2"');
 assert.throws(()=>reviewTechnicalE2eWorkflowCalls(response,pins),/adaptive.CompleteAdaptive response version drift/);
 const extra=fixture();
 Object.assign(extra.adaptive.States,{Unknown:extra.adaptive.States.Tick0});
 assert.throws(()=>reviewTechnicalE2eWorkflowCalls(extra,pins),/adaptive task inventory drift/);
});
