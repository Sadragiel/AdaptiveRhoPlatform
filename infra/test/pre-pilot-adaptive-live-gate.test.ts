import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewPrePilotAdaptiveLive} from '../lib/pre-pilot-adaptive-live-gate.js';

const account='000000000000';
const launch=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-launch:2`;
const completion=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-completion:3`;
const ready=()=>({
  executionResourceIds:['AdaptiveLaunchFunction','AdaptiveControllerWorkflow'],
  expectedLaunchArn:launch,expectedCompletionArn:completion,
  reservedConcurrency:{controller:1,gateway:2,watchdog:1,completion:1,launch:1} as const,
  parentDefinition:{StartAt:'DispatchExecution',States:{
    DispatchExecution:{Type:'Task',Parameters:{FunctionName:launch},Next:'VerifyAdaptivePair'},
    VerifyAdaptivePair:{Type:'Task',Parameters:{FunctionName:completion},Next:'Succeeded'},
    Succeeded:{Type:'Succeed'}
  }}
});

test('accepts only the qualified adaptive parent tail and enabled bounded hosts',()=>{
  const result=reviewPrePilotAdaptiveLive(ready());
  assert.equal(result.ready,true);assert.deepEqual(result.blockers,[]);
  assert.equal(result.technicalAcceptanceRequired,true);assert.equal(result.pilotLaunchAuthorized,false);
});

test('classifies the observed disabled foundation and legacy scientific tail as not ready',()=>{
  const input:any=ready();
  input.executionResourceIds=[];
  input.reservedConcurrency={controller:0,gateway:0,watchdog:0,completion:0,launch:null};
  input.parentDefinition={States:{
    DispatchExecution:{Parameters:{FunctionName:'dispatcher'},Next:'VerifyExecution'},
    VerifyExecution:{},DispatchReduction:{},VerifyReduction:{}
  }};
  const result=reviewPrePilotAdaptiveLive(input);
  assert.equal(result.ready,false);
  for(const blocker of ['missing:AdaptiveLaunchFunction','missing:AdaptiveControllerWorkflow',
    'disabled-concurrency:controller','disabled-concurrency:gateway','disabled-concurrency:watchdog',
    'disabled-concurrency:completion','disabled-concurrency:launch','parent:not-bound-to-adaptive-launch',
    'parent:not-bound-to-adaptive-completion','parent:legacy-tail-reachable:VerifyExecution',
    'parent:legacy-tail-reachable:DispatchReduction','parent:legacy-tail-reachable:VerifyReduction'])
    assert(result.blockers.includes(blocker),blocker);
});

test('fails closed on unqualified or cross-region expected functions',()=>{
  const input:any=ready();input.expectedLaunchArn=input.expectedLaunchArn.replace(':2','');
  assert.throws(()=>reviewPrePilotAdaptiveLive(input));
});
