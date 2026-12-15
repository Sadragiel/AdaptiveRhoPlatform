import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertActiveParentAdaptiveBindingsV2,assertActiveParentVerificationThrottleRetryV2,assertAdaptiveControllerCompletionBindingV2,planActiveParentCompletionRenewalV2,planActiveParentDispatcherRenewalV2,planActiveParentStaticSuffixRenewalV2} from '../lib/scientific-active-parent-rebind-v2.js';

const hash = (value: unknown) => contentHash(Buffer.from(JSON.stringify(value)));
const oldArn = 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:6';
const newArn = 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:99';
const oldLaunchArn = 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-launch:17';
const newLaunchArn = 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-launch:27';
function fixture(): any {
  const path = resolve(__dirname, '../../artifacts/step14b/adaptive-baseline-f19e9628-344f-4d1f-9132-0b450dfd5464/ControlPlane-template.json');
  return JSON.parse(readFileSync(path, 'utf8').replaceAll('<ACCOUNT_ID>', '000000000000'));
}

test('active parent projection changes four exact dispatcher references and one invoke grant', () => {
  const before = fixture();
  const result = planActiveParentDispatcherRenewalV2(before, hash(before), oldArn, newArn);
  const after: any = result.template;
  assert.equal(result.deployable, false);
  assert.equal(result.dispatcherReferences, 4);
  assert.equal(result.launchInitializationRetryAdded, true);
  assert.equal(result.modifiedLogicalIds.length, 2);
  assert.equal(JSON.stringify(after).split(oldArn).length - 1, 0);
  assert.equal(JSON.stringify(after).split(newArn).length - 1, 5);
  assert.deepEqual(after.Resources.ScientificV2GateBCAB9F22, before.Resources.ScientificV2GateBCAB9F22);
});

test('qualified active parent projection atomically rebinds DispatchExecution and its invoke grant', () => {
  const before = fixture();
  const result = planActiveParentDispatcherRenewalV2(before, hash(before), oldArn, newArn,
    {oldArn: oldLaunchArn, newArn: newLaunchArn});
  const after: any = result.template;
  assert.equal(result.adaptiveLaunchReferenceRenewed, true);
  assert.equal(JSON.stringify(after).split(oldLaunchArn).length - 1, 0);
  assert.equal(JSON.stringify(after).split(newLaunchArn).length - 1, 2);
  const joined = after.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1]
    .map((part: unknown) => typeof part === 'string' ? part : 'INTRINSIC').join('');
  assert.equal(JSON.parse(joined).States.DispatchExecution.Parameters.FunctionName, newLaunchArn);
});

test('post-static parent suffix installs the target dispatcher while preserving an already current launch', () => {
  const before=fixture();
  const first=planActiveParentDispatcherRenewalV2(before,hash(before),oldArn,newArn,
    {oldArn:oldLaunchArn,newArn:newLaunchArn}).template as any;
  const historicalDispatcher=oldArn.replace(':6',':5');
  for(const stage of ['Generation','Evaluation','Training','Selection']){
    const parts=first.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1];
    first.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1]=parts.map((part:unknown)=>
      typeof part==='string'?part.replaceAll(newArn,historicalDispatcher):part);
  }
  const row=first.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement
    .find((entry:any)=>Array.isArray(entry.Resource)&&entry.Resource.includes(newArn));
  row.Resource=row.Resource.map((resource:string)=>resource===newArn?historicalDispatcher:resource);
  const result=planActiveParentStaticSuffixRenewalV2(first,hash(first),historicalDispatcher,newArn,newLaunchArn,newLaunchArn);
  assert.equal(JSON.stringify(result.template).split(newArn).length-1,5);
  assert.equal(JSON.stringify(result.template).split(newLaunchArn).length-1,2);
  assert.equal(result.adaptiveLaunchReferenceRenewed,false);
});

test('post-static parent suffix atomically installs both target dispatcher and renewed launch', () => {
  const before=fixture();
  const result=planActiveParentStaticSuffixRenewalV2(before,hash(before),oldArn,newArn,oldLaunchArn,newLaunchArn);
  assert.equal(JSON.stringify(result.template).split(newArn).length-1,5);
  assert.equal(JSON.stringify(result.template).split(newLaunchArn).length-1,2);
  assert.equal(result.adaptiveLaunchReferenceRenewed,true);
});

for (const issue of ['wrong baseline', 'unqualified target', 'foreign launch account', 'same launch version', 'missing invoke grant']) {
  test(`qualified active parent projection rejects ${issue}`, () => {
    const before = fixture();
    let oldLaunch = oldLaunchArn, newLaunch = newLaunchArn;
    if (issue === 'wrong baseline') oldLaunch = oldLaunchArn.replace(':17', ':16');
    if (issue === 'unqualified target') newLaunch = newLaunchArn.replace(':27', '');
    if (issue === 'foreign launch account') newLaunch = newLaunchArn.replace('000000000000', '111111111111');
    if (issue === 'same launch version') newLaunch = oldLaunchArn;
    if (issue === 'missing invoke grant') {
      const statements = before.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement;
      const row = statements.find((entry: any) => Array.isArray(entry.Resource) && entry.Resource.includes(oldLaunchArn));
      row.Resource = row.Resource.filter((resource: unknown) => resource !== oldLaunchArn);
    }
    assert.throws(() => planActiveParentDispatcherRenewalV2(before, hash(before), oldArn, newArn,
      {oldArn: oldLaunch, newArn: newLaunch}));
  });
}

for (const issue of ['template drift', 'partial definition', 'policy drift', 'foreign account', 'same version']) {
  test(`active parent projection rejects ${issue}`, () => {
    const template = fixture(), pinned = hash(template);
    let target = newArn;
    if (issue === 'template drift') template.Resources.ScientificV2GateBCAB9F22.Properties.Timeout++;
    if (issue === 'partial definition') {
      const parts = template.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1];
      const i = parts.findIndex((part: unknown) => typeof part === 'string' && part.includes(oldArn));
      parts[i] = parts[i].replace(oldArn, newArn);
    }
    if (issue === 'policy drift') {
      const statements = template.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement;
      statements.find((row: any) => Array.isArray(row.Resource) && row.Resource.includes(oldArn)).Condition.StringEquals['aws:RequestedRegion'] = 'us-west-2';
    }
    if (issue === 'foreign account') target = newArn.replace('000000000000', '111111111111');
    if (issue === 'same version') target = oldArn;
    assert.throws(() => planActiveParentDispatcherRenewalV2(template,
      issue === 'template drift' ? pinned : hash(template), oldArn, target));
  });
}

const oldCompletion = 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:2';
const newCompletion = oldCompletion.replace(/:2$/, ':40');
const readDefinition = (template: any) => JSON.parse(template.Resources.ScientificV2Workflow80641A01.Properties
  .DefinitionString['Fn::Join'][1].map((part: unknown) => typeof part === 'string' ? part : 'INTRINSIC').join(''));
const parentPolicy = (template: any) => template.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument;
const desiredBindings = {dispatcher:newArn, launch:newLaunchArn, completion:newCompletion};

test('parent projection rejects the historical completion and replaces it in the state and scoped policy', () => {
  const prior = fixture();
  const deployed = planActiveParentDispatcherRenewalV2(prior,hash(prior),oldArn,newArn,
    {oldArn:oldLaunchArn,newArn:newLaunchArn}).template;
  assert.equal(readDefinition(deployed).States.VerifyAdaptivePair.Parameters.FunctionName,oldCompletion);
  assert.throws(() => assertActiveParentAdaptiveBindingsV2(readDefinition(deployed),parentPolicy(deployed),desiredBindings),
    /parent adaptive completion binding mismatch/);
  const {template,afterTemplateHash} = planActiveParentCompletionRenewalV2(deployed,hash(deployed),desiredBindings);
  const expected = readDefinition(deployed);
  assert.throws(()=>assertActiveParentVerificationThrottleRetryV2(expected),/throttle retry drift/);
  expected.States.VerifyAdaptivePair.Parameters.FunctionName = newCompletion;
  expected.States.VerifyAdaptivePair.Retry=[{ErrorEquals:['Lambda.TooManyRequestsException'],IntervalSeconds:2,BackoffRate:2,MaxAttempts:2}];
  const drift=structuredClone(expected);
  drift.States.VerifyAdaptivePair.Retry[0].ErrorEquals.push('States.ALL');
  assert.throws(()=>assertActiveParentVerificationThrottleRetryV2(drift),/throttle retry drift/);
  assert.deepEqual(readDefinition(template),expected);
  assert.equal(JSON.stringify(template).split(oldCompletion+'"').length,1);
  assertActiveParentAdaptiveBindingsV2(readDefinition(template),parentPolicy(template),desiredBindings);
  assert.equal(afterTemplateHash,hash(template));
  assert.equal(planActiveParentCompletionRenewalV2(template,afterTemplateHash,desiredBindings).template,template);
});

test('parent verification rejects wrong IAM scope and stale or unqualified stage bindings', () => {
  const prior = fixture();
  const current = planActiveParentDispatcherRenewalV2(prior,hash(prior),oldArn,newArn,
    {oldArn:oldLaunchArn,newArn:newLaunchArn}).template;
  const {template} = planActiveParentCompletionRenewalV2(current,hash(current),desiredBindings);
  const [definition,policy] = [readDefinition(template),parentPolicy(template)];
  for (const bad of [oldCompletion,newCompletion.replace(/:40$/,':alias'),newCompletion.replace(/:40$/,''),
    newCompletion.replace('us-east-1','us-west-2'),newCompletion.replace('000000000000','111111111111')]) {
    const mixed = structuredClone(definition);
    mixed.States.VerifyAdaptivePair.Parameters.FunctionName=bad;
    assert.throws(() => assertActiveParentAdaptiveBindingsV2(mixed,policy,desiredBindings));
  }
  for (const bad of [oldCompletion,newCompletion.replace(/:40$/,'*'),newCompletion.replace(/:40$/,'')]) {
    const stalePolicy = structuredClone(policy);
    stalePolicy.Statement.find((row:any)=>Array.isArray(row.Resource)&&row.Resource.includes(newCompletion)).Resource.push(bad);
    const boundPolicy = stalePolicy.Statement.find((row:any)=>Array.isArray(row.Resource)&&row.Resource.includes(newCompletion));
    if (bad.endsWith('*')) boundPolicy.Resource = boundPolicy.Resource.filter((arn:string)=>arn!==newCompletion);
    assert.throws(() => assertActiveParentAdaptiveBindingsV2(definition,stalePolicy,desiredBindings));
  }
  const wrongDispatcher=structuredClone(definition);
  wrongDispatcher.States.DispatchSelection.Parameters.FunctionName=oldArn;
  assert.throws(() => assertActiveParentAdaptiveBindingsV2(wrongDispatcher,policy,desiredBindings), /Selection dispatcher/);
});

test('controller and parent completion qualification requires the same exact controller host version', () => {
  const definition = {States:{CompleteAdaptive:{
    Resource:'arn:aws:states:::lambda:invoke',
    Arguments:{InvocationType:'RequestResponse',Payload:{operation:'complete'},FunctionName:`{% "${newCompletion}" %}`},
    Output:'{% ($assert($states.result.ExecutedVersion = "40","Completion version"); $states.result.Payload) %}',
  }}};
  assertAdaptiveControllerCompletionBindingV2(definition,newCompletion);
  assert.throws(() => assertAdaptiveControllerCompletionBindingV2(definition,oldCompletion), /binding mismatch/);
  definition.States.CompleteAdaptive.Output = definition.States.CompleteAdaptive.Output.replace('"40"','"2"');
  assert.throws(() => assertAdaptiveControllerCompletionBindingV2(definition,newCompletion), /verify its version/);
});
