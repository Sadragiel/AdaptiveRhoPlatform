/** Offline projection of the already active parent workflow's dispatcher pin.
 * It is intentionally not a deployment plan: the new qualified Lambda ARN
 * and a fresh ControlPlane baseline still require live readback and review. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

const digest = (value: unknown) => contentHash(Buffer.from(JSON.stringify(value)));
const parentId = 'ScientificV2Workflow80641A01';
const rolePolicyId = 'ScientificV2RoleDefaultPolicy9858D04E';
const launchInitializationRetry = [{
  ErrorEquals: ['Lambda.ServiceException', 'Lambda.AWSLambdaException', 'Lambda.SdkClientException', 'Lambda.TooManyRequestsException'],
  IntervalSeconds: 2,
  BackoffRate: 2,
  MaxAttempts: 3,
}];

export function planActiveParentDispatcherRenewalV2(
  template: unknown, expectedTemplateHash: string, oldDispatcherArn: string, newDispatcherArn: string,
  adaptiveLaunchBinding?: {oldArn: string; newArn: string},
) {
  assert.equal(digest(template), expectedTemplateHash, 'ControlPlane template hash mismatch');
  const arn = /^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-scientific-dispatcher:([1-9][0-9]{0,8})$/;
  const oldMatch = arn.exec(oldDispatcherArn), newMatch = arn.exec(newDispatcherArn);
  assert(oldMatch && newMatch, 'qualified dispatcher ARN required');
  assert.equal(newMatch[1], oldMatch[1], 'dispatcher account changed');
  assert.notEqual(newDispatcherArn, oldDispatcherArn, 'dispatcher version not renewed');
  const resources = (template as any)?.Resources as Record<string, any>;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));
  const parent = resources[parentId], policy = resources[rolePolicyId];
  assert.equal(parent?.Type, 'AWS::StepFunctions::StateMachine');
  assert.equal(parent.Properties?.StateMachineType, 'STANDARD');
  assert.equal(policy?.Type, 'AWS::IAM::Policy');
  const join = parent.Properties?.DefinitionString?.['Fn::Join'];
  assert(Array.isArray(join) && join.length === 2 && join[0] === '' && Array.isArray(join[1]), 'unsupported parent definition intrinsic');
  const parts = join[1];
  assert(parts.every((part: unknown) => typeof part === 'string' || (part && typeof part === 'object' && !Array.isArray(part))));
  const joined = parts.map((part: unknown) => typeof part === 'string' ? part : 'INTRINSIC').join('');
  const definition = JSON.parse(joined);
  assert.equal(definition.TimeoutSeconds, 7200, 'parent workflow timeout changed');
  for (const stage of ['Generation', 'Evaluation', 'Training', 'Selection']) {
    const state = definition.States?.[`Dispatch${stage}`];
    assert.equal(state?.Resource, 'arn:aws:states:::lambda:invoke.waitForTaskToken', `${stage} dispatch transport changed`);
    assert.equal(state?.TimeoutSeconds, 900, `${stage} dispatch timeout changed`);
    assert.equal(state?.Parameters?.FunctionName, oldDispatcherArn, `${stage} dispatcher binding changed`);
    assert.equal(state?.Parameters?.Payload?.work?.task_class, stage.toLowerCase(), `${stage} work class changed`);
    assert.equal(state?.Retry, undefined, `${stage} dispatch retry added`);
  }
  const oldCount = parts.reduce((sum: number, part: unknown) => sum +
    (typeof part === 'string' ? part.split(oldDispatcherArn).length - 1 : 0), 0);
  assert.equal(oldCount, 4, 'parent dispatcher binding count changed');
  assert.equal(parts.reduce((sum: number, part: unknown) => sum +
    (typeof part === 'string' ? part.split(newDispatcherArn).length - 1 : 0), 0), 0, 'new dispatcher already present');
  const statements = policy.Properties?.PolicyDocument?.Statement;
  assert(Array.isArray(statements));
  const candidates = statements.filter((row: any) => Array.isArray(row.Resource) && row.Resource.includes(oldDispatcherArn));
  assert.equal(candidates.length, 1, 'parent dispatcher invoke policy missing or ambiguous');
  const row = candidates[0];
  assert.equal(row.Effect, 'Allow');
  assert.deepEqual(row.Action, ['lambda:InvokeFunction']);
  assert.deepEqual(row.Condition, {StringEquals: {'aws:RequestedRegion': 'us-east-1'}});
  assert.equal(row.Resource.filter((resource: unknown) => resource === oldDispatcherArn).length, 1);
  const next: any = structuredClone(template);
  next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] = parts.map((part: unknown) =>
    typeof part === 'string' ? part.replaceAll(oldDispatcherArn, newDispatcherArn) : structuredClone(part));
  const dispatchExecution = definition.States?.DispatchExecution;
  let adaptiveLaunchReferenceRenewed = false;
  if (adaptiveLaunchBinding) {
    const launchArn = /^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-adaptive-launch:([1-9][0-9]{0,8})$/;
    const oldLaunch = launchArn.exec(adaptiveLaunchBinding.oldArn), newLaunch = launchArn.exec(adaptiveLaunchBinding.newArn);
    assert(oldLaunch && newLaunch, 'qualified adaptive launch ARN required');
    assert.equal(oldLaunch[1], oldMatch[1], 'adaptive launch account differs from dispatcher account');
    assert.equal(newLaunch[1], oldMatch[1], 'new adaptive launch account differs from dispatcher account');
    assert.notEqual(adaptiveLaunchBinding.newArn, adaptiveLaunchBinding.oldArn, 'adaptive launch version not renewed');
    assert.equal(dispatchExecution?.Resource, 'arn:aws:states:::lambda:invoke.waitForTaskToken', 'adaptive launch transport changed');
    assert.equal(dispatchExecution?.Parameters?.FunctionName, adaptiveLaunchBinding.oldArn, 'parent adaptive launch baseline mismatch');
    const launchCount = parts.reduce((sum: number, part: unknown) => sum +
      (typeof part === 'string' ? part.split(adaptiveLaunchBinding.oldArn).length - 1 : 0), 0);
    assert.equal(launchCount, 1, 'parent adaptive launch binding count changed');
    assert.equal(parts.reduce((sum: number, part: unknown) => sum +
      (typeof part === 'string' ? part.split(adaptiveLaunchBinding.newArn).length - 1 : 0), 0), 0, 'new adaptive launch already present');
    next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] =
      next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1].map((part: unknown) =>
        typeof part === 'string' ? part.replaceAll(adaptiveLaunchBinding.oldArn, adaptiveLaunchBinding.newArn) : structuredClone(part));
    adaptiveLaunchReferenceRenewed = true;
  }
  let launchInitializationRetryAdded = false;
  let launchInitializationRetryAlreadyPresent = false;
  if (dispatchExecution?.Resource === 'arn:aws:states:::lambda:invoke.waitForTaskToken' &&
      /^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*$/.test(dispatchExecution?.Parameters?.FunctionName ?? '')) {
    if (dispatchExecution.Retry === undefined) {
      const marker = '"DispatchExecution":{', retry = `"Retry":${JSON.stringify(launchInitializationRetry)},`;
      const candidates = next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1]
        .filter((part: unknown) => typeof part === 'string' && part.includes(marker));
      assert.equal(candidates.length, 1, 'adaptive DispatchExecution definition missing or ambiguous');
      next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] = next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1].map((part: unknown) =>
        typeof part === 'string' ? part.replace(marker, marker + retry) : structuredClone(part));
      launchInitializationRetryAdded = true;
    } else {
      assert.deepEqual(dispatchExecution.Retry, launchInitializationRetry, 'launch initialization retry drift');
      launchInitializationRetryAlreadyPresent = true;
    }
  }
  const nextDefinition = JSON.parse(next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1]
    .map((part: unknown) => typeof part === 'string' ? part : 'INTRINSIC').join(''));
  for (const stage of ['Generation', 'Evaluation', 'Training', 'Selection'])
    assert.equal(nextDefinition.States[`Dispatch${stage}`].Parameters.FunctionName, newDispatcherArn);
  if (launchInitializationRetryAdded) assert.deepEqual(nextDefinition.States.DispatchExecution.Retry, launchInitializationRetry);
  if (adaptiveLaunchBinding) assert.equal(nextDefinition.States.DispatchExecution.Parameters.FunctionName, adaptiveLaunchBinding.newArn);
  const nextStatements = next.Resources[rolePolicyId].Properties.PolicyDocument.Statement;
  const index = statements.indexOf(row);
  nextStatements[index].Resource = row.Resource.map((resource: unknown) =>
    resource === oldDispatcherArn ? newDispatcherArn : resource);
  if (adaptiveLaunchBinding) {
    assert.equal(row.Resource.filter((resource: unknown) => resource === adaptiveLaunchBinding.oldArn).length, 1,
      'parent adaptive launch invoke policy missing or ambiguous');
    assert.equal(row.Resource.filter((resource: unknown) => resource === adaptiveLaunchBinding.newArn).length, 0,
      'new adaptive launch invoke policy already present');
    nextStatements[index].Resource = nextStatements[index].Resource.map((resource: unknown) =>
      resource === adaptiveLaunchBinding.oldArn ? adaptiveLaunchBinding.newArn : resource);
  }
  const expectedParent = structuredClone(parent);
  expectedParent.Properties.DefinitionString['Fn::Join'][1] = next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1];
  assert.deepEqual(next.Resources[parentId], expectedParent, 'parent changed outside dispatcher binding');
  const expectedPolicy = structuredClone(policy);
  expectedPolicy.Properties.PolicyDocument.Statement[index].Resource = nextStatements[index].Resource;
  assert.deepEqual(next.Resources[rolePolicyId], expectedPolicy, 'role policy changed outside dispatcher invoke');
  for (const [id, resource] of Object.entries(resources))
    if (id !== parentId && id !== rolePolicyId) assert.deepEqual(next.Resources[id], resource, `unreviewed ControlPlane resource: ${id}`);
  assert.deepEqual(Object.keys(next.Resources).sort(), Object.keys(resources).sort());
  for (const key of Object.keys(template as object))
    if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key], `unreviewed ControlPlane field: ${key}`);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: digest(next),
    modifiedLogicalIds: [parentId, rolePolicyId] as const, dispatcherReferences: 4 as const, launchInitializationRetryAdded,launchInitializationRetryAlreadyPresent,
    adaptiveLaunchReferenceRenewed, expectedAdaptiveLaunchArn: adaptiveLaunchBinding?.newArn,
    deployable: false as const, deploymentAuthorized: false as const};
}

export function planActiveParentAdaptiveLaunchRenewalV2(
  template: unknown, expectedTemplateHash: string, oldLaunchArn: string, newLaunchArn: string,
) {
  assert.equal(digest(template), expectedTemplateHash, 'ControlPlane template hash mismatch');
  const launchArn=/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-adaptive-launch:([1-9][0-9]{0,8})$/;
  const oldMatch=launchArn.exec(oldLaunchArn),newMatch=launchArn.exec(newLaunchArn);assert(oldMatch&&newMatch,'qualified adaptive launch ARN required');
  assert.equal(oldMatch[1],newMatch[1],'adaptive launch account changed');assert.notEqual(oldLaunchArn,newLaunchArn,'adaptive launch version not renewed');
  const resources=(template as any)?.Resources as Record<string,any>;assert(resources&&typeof resources==='object'&&!Array.isArray(resources));
  const parent=resources[parentId],policy=resources[rolePolicyId];assert.equal(parent?.Type,'AWS::StepFunctions::StateMachine');assert.equal(policy?.Type,'AWS::IAM::Policy');
  const join=parent.Properties?.DefinitionString?.['Fn::Join'];assert(Array.isArray(join)&&join.length===2&&join[0]===''&&Array.isArray(join[1]));const parts=join[1];
  const joined=parts.map((part:unknown)=>typeof part==='string'?part:'INTRINSIC').join(''),definition=JSON.parse(joined),dispatch=definition.States?.DispatchExecution;
  assert.equal(dispatch?.Resource,'arn:aws:states:::lambda:invoke.waitForTaskToken');assert.equal(dispatch?.Parameters?.FunctionName,oldLaunchArn,'parent adaptive launch baseline mismatch');
  assert.deepEqual(dispatch.Retry,launchInitializationRetry,'launch initialization retry drift');
  const count=(arn:string)=>parts.reduce((sum:number,part:unknown)=>sum+(typeof part==='string'?part.split(arn).length-1:0),0);assert.equal(count(oldLaunchArn),1);assert.equal(count(newLaunchArn),0);
  const statements=policy.Properties?.PolicyDocument?.Statement;assert(Array.isArray(statements));const candidates=statements.filter((row:any)=>Array.isArray(row.Resource)&&row.Resource.includes(oldLaunchArn));assert.equal(candidates.length,1);
  const row=candidates[0];assert.equal(row.Effect,'Allow');assert.deepEqual(row.Action,['lambda:InvokeFunction']);assert.deepEqual(row.Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1'}});assert.equal(row.Resource.filter((x:unknown)=>x===oldLaunchArn).length,1);assert.equal(row.Resource.includes(newLaunchArn),false);
  const next:any=structuredClone(template);next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1]=parts.map((part:unknown)=>typeof part==='string'?part.replaceAll(oldLaunchArn,newLaunchArn):structuredClone(part));
  const index=statements.indexOf(row);next.Resources[rolePolicyId].Properties.PolicyDocument.Statement[index].Resource=row.Resource.map((x:unknown)=>x===oldLaunchArn?newLaunchArn:x);
  const nextDefinition=JSON.parse(next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1].map((part:unknown)=>typeof part==='string'?part:'INTRINSIC').join(''));assert.equal(nextDefinition.States.DispatchExecution.Parameters.FunctionName,newLaunchArn);
  const expectedParent=structuredClone(parent);expectedParent.Properties.DefinitionString['Fn::Join'][1]=next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1];assert.deepEqual(next.Resources[parentId],expectedParent);
  const expectedPolicy=structuredClone(policy);expectedPolicy.Properties.PolicyDocument.Statement[index].Resource=next.Resources[rolePolicyId].Properties.PolicyDocument.Statement[index].Resource;assert.deepEqual(next.Resources[rolePolicyId],expectedPolicy);
  for(const [id,resource] of Object.entries(resources))if(id!==parentId&&id!==rolePolicyId)assert.deepEqual(next.Resources[id],resource,`unreviewed ControlPlane resource: ${id}`);
  return{template:next,beforeTemplateHash:expectedTemplateHash,afterTemplateHash:digest(next),modifiedLogicalIds:[parentId,rolePolicyId] as const,dispatcherReferences:4 as const,launchInitializationRetryAdded:false,launchInitializationRetryAlreadyPresent:true,adaptiveLaunchReferenceRenewed:true,expectedAdaptiveLaunchArn:newLaunchArn,deployable:false as const,deploymentAuthorized:false as const};
}

/** A post-static parent suffix must install the current campaign dispatcher as
 * well as the current invocation's adaptive launch.  A launch-only renewal is
 * valid only after the campaign parent was already fully deployed. */
export function planActiveParentStaticSuffixRenewalV2(
  template:unknown,expectedTemplateHash:string,oldDispatcherArn:string,newDispatcherArn:string,
  oldLaunchArn:string,newLaunchArn:string,
) {
  return planActiveParentDispatcherRenewalV2(template,expectedTemplateHash,oldDispatcherArn,newDispatcherArn,
    oldLaunchArn===newLaunchArn?undefined:{oldArn:oldLaunchArn,newArn:newLaunchArn});
}

const verificationThrottleRetry = [{
  ErrorEquals: ['Lambda.TooManyRequestsException'], IntervalSeconds: 2, BackoffRate: 2, MaxAttempts: 2,
}];

export function assertActiveParentVerificationThrottleRetryV2(definition: any) {
  assert.deepEqual(definition?.States?.VerifyAdaptivePair?.Retry, verificationThrottleRetry,
    'parent read-only verification throttle retry drift');
}

type AdaptiveParentBindings = {dispatcher: string; launch: string; completion: string};

function assertParentFunctionArn(arn: string, name: string, account: string) {
  assert.match(account, /^[0-9]{12}$/);
  assert.match(arn, new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-${name}:[1-9][0-9]{0,8}$`),
    `qualified same-account ${name} ARN required`);
}

export function assertActiveParentAdaptiveBindingsV2(
  definition: any, document: any, expected: AdaptiveParentBindings,
) {
  const {dispatcher, launch, completion} = expected;
  const account = dispatcher.split(':')[4];
  assertParentFunctionArn(dispatcher, 'scientific-dispatcher', account);
  assertParentFunctionArn(launch, 'adaptive-launch', account);
  assertParentFunctionArn(completion, 'adaptive-completion', account);
  const states = definition?.States, verify = states?.VerifyAdaptivePair;
  for (const stage of ['Generation', 'Evaluation', 'Training', 'Selection']) {
    const state = states?.[`Dispatch${stage}`];
    assert.equal(state?.Parameters?.FunctionName, dispatcher, `parent ${stage} dispatcher binding mismatch`);
  }
  assert.equal(states?.DispatchExecution?.Parameters?.FunctionName, launch, 'parent adaptive launch binding mismatch');
  assert.equal(states.DispatchExecution.Next, 'VerifyAdaptivePair');
  assert.equal(verify?.Parameters?.FunctionName, completion, 'parent adaptive completion binding mismatch');
  assert.equal(verify.Type, 'Task');
  assert.equal(verify.Resource, 'arn:aws:states:::lambda:invoke');
  assert.deepEqual(verify.Parameters.Payload, {
    operation: 'verify-adaptive-pair', 'executionArn.$': '$$.Execution.Id', 'output.$': '$.adaptivePair',
  });
  assert.equal(verify.Next, 'CheckAdaptivePair');
  assert.equal(states.CheckAdaptivePair?.Choices?.[0]?.Next, 'InstallAdaptivePair');
  assert.equal(states.InstallAdaptivePair?.Next, 'Succeeded');

  assert(Array.isArray(document?.Statement));
  const resources = [dispatcher, launch, completion];
  const functionPrefixes = resources.map(arn => arn.slice(0, arn.lastIndexOf(':')));
  const candidates = document.Statement.filter((row: any) =>
    [row.Resource].flat().some(value => typeof value === 'string' &&
      functionPrefixes.some(prefix => value === prefix || value.startsWith(prefix + ':'))));
  assert.equal(candidates.length, 1, 'parent qualified invoke policy missing or ambiguous');
  const [invoke] = candidates;
  assert.equal(invoke.Effect, 'Allow');
  assert.deepEqual(invoke.Action, ['lambda:InvokeFunction']);
  assert.deepEqual(invoke.Condition, {StringEquals: {'aws:RequestedRegion': 'us-east-1'}});
  assert(Array.isArray(invoke.Resource));
  assert.deepEqual([...invoke.Resource].sort(), resources.sort(), 'parent qualified invoke resources mismatch');
  return {invoke};
}

/** Rebind the read-only parent verification to the completion version used by
 * the same controller. The planner replaces exactly the prior invoke resource. */
export function planActiveParentCompletionRenewalV2(
  template: any, expectedTemplateHash: string, expected: AdaptiveParentBindings,
) {
  assert.equal(digest(template), expectedTemplateHash, 'ControlPlane template hash mismatch');
  const parts = template.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] as unknown[];
  const document = template.Resources[rolePolicyId].Properties.PolicyDocument;
  const parse = (parts: unknown[]) => JSON.parse(parts.map(part => typeof part === 'string' ? part : 'INTRINSIC').join(''));
  const definition = parse(parts);
  const oldArn = definition.States?.VerifyAdaptivePair?.Parameters?.FunctionName;
  assert.equal(typeof oldArn, 'string', 'parent adaptive completion baseline missing');
  const {invoke} = assertActiveParentAdaptiveBindingsV2(definition, document, {...expected, completion: oldArn});
  const priorRetry=definition.States.VerifyAdaptivePair.Retry;
  if(priorRetry!==undefined)assertActiveParentVerificationThrottleRetryV2(definition);
  if (oldArn === expected.completion && priorRetry!==undefined) return {template, afterTemplateHash: expectedTemplateHash};

  const name = JSON.stringify(oldArn), replacement = JSON.stringify(expected.completion);
  const occurrences = parts.reduce<number>((count, part) => count +
    (typeof part === 'string' ? part.split(name).length - 1 : 0), 0);
  assert.equal(occurrences, 1, 'parent adaptive completion binding must occur exactly once');
  const next = structuredClone(template);
  let projectedParts = parts.map(part => typeof part === 'string' ? part.replace(name, replacement) : structuredClone(part));
  if(priorRetry===undefined){
    const marker='"VerifyAdaptivePair":{';
    assert.equal(projectedParts.filter(part=>typeof part==='string'&&part.includes(marker)).length,1,
      'missing or ambiguous read-only verification state');
    projectedParts=projectedParts.map(part=>typeof part==='string'
      ?part.replace(marker,marker+'"Retry":'+JSON.stringify(verificationThrottleRetry)+','):part);
  }
  next.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] = projectedParts;
  const nextDocument = next.Resources[rolePolicyId].Properties.PolicyDocument;
  nextDocument.Statement[document.Statement.indexOf(invoke)].Resource = invoke.Resource.map((resource: string) =>
    resource === oldArn ? expected.completion : resource);
  const projectedDefinition=parse(projectedParts);
  assertActiveParentAdaptiveBindingsV2(projectedDefinition, nextDocument, expected);
  assertActiveParentVerificationThrottleRetryV2(projectedDefinition);
  return {template: next, afterTemplateHash: digest(next)};
}

export function assertAdaptiveControllerCompletionBindingV2(definition: any, completion: string) {
  const state = definition?.States?.CompleteAdaptive;
  assert.equal(state?.Resource, 'arn:aws:states:::lambda:invoke');
  assert.equal(state.Arguments?.Payload?.operation, 'complete');
  assert.equal(state.Arguments?.InvocationType, 'RequestResponse');
  const pins = state.Arguments?.FunctionName?.match(/arn:aws:lambda:[^":]+:[0-9]{12}:function:adaptive-rho-dev-adaptive-completion:[^"\s]+/g);
  assert.deepEqual(pins, [completion], 'controller adaptive completion binding mismatch');
  assert(state.Output?.includes(`$states.result.ExecutedVersion = "${completion.split(':').at(-1)}"`),
    'controller adaptive completion output does not verify its version');
}
