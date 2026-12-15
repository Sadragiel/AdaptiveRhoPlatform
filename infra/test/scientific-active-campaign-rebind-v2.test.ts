import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {assertValidatorConfigurationChainV2,assertValidatorRuntimeIamBindingV2,inspectActiveScientificRebindBaselineV2, planActiveRegisteredHostRenewalV2,
  planActiveValidatorRenewalV2,planActiveValidatorFinalizerRenewalV2,
  planActiveScientificWorkflowRenewalV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {scientificWorkflowVersionDescriptionV2} from '../lib/scientific-upstream-deployment-v2.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import {scientificObserverWorkflowV2} from '../lib/scientific-observer-workflow-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {upstreamFixture, hash} from './fixtures/scientific-upstream.js';

function activeFixture() {
  const {profile} = upstreamFixture();
  const raw = JSON.stringify(profile);
  const variables = {SCIENTIFIC_UPSTREAM_PROFILE: raw, SCIENTIFIC_UPSTREAM_PROFILE_HASH: hash(profile)};
  const resources: Record<string, unknown> = {};
  for (const kind of ['Controller', 'Observer', 'Dispatcher']) {
    const prefix = kind === 'Dispatcher' ? 'launching-dispatcher' : kind.toLowerCase();
    const digest = hash(`${kind}-old-code`).slice(7);
    resources[`ScientificV2${kind}Function`] = {
      Type: 'AWS::Lambda::Function',
      Properties: {ReservedConcurrentExecutions: 1, Environment: {Variables: structuredClone(variables)},
        Code: {S3Bucket: 'cdk-hnb659fds-assets-000000000000-us-east-1',
          S3Key: `scientific-v2/${prefix}/${digest}.zip`, S3ObjectVersion: `OLD_${kind}`}},
    };
  }
  resources.ScientificV2FinalizerFunction = {
    Type: 'AWS::Lambda::Function',
    Properties: {ReservedConcurrentExecutions: 1, Environment: {Variables: {
      SCIENTIFIC_FINALIZER_PINS: JSON.stringify({campaignId: profile.campaignId,
        configurationHash: profile.configurationHash, pin: profile.validator, scopeHash: profile.scopeHash}),
    }}},
  };
  resources.ScientificV2ValidatorFunction = {
    Type: 'AWS::Lambda::Function',
    Properties: {PackageType: 'Image', ReservedConcurrentExecutions: 1,
      Code: {ImageUri: `000000000000.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${profile.validator.codeHash}`},
      Environment: {Variables: {
        VALIDATOR_SCOPE_HASH: profile.scopeHash, VALIDATOR_CODE_HASH: profile.validator.codeHash,
        VALIDATOR_BUCKET_OWNER: '000000000000',
      }}},
  };
  resources.ScientificV2ValidatorRole = {
    Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-validator',
      AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
      Policies:[{PolicyName:'ReadOnlyScientificValidation',PolicyDocument:{Version:'2012-10-17',Statement:[
        {Sid:'ReadVersionedCampaignArtifacts',Effect:'Allow',Action:['s3:GetObjectVersion'],
          Resource:['generation','evaluation','training','selection','execution','reduction'].map(stage=>
            `arn:aws:s3:::adaptive-rho-dev-artifacts-000000000000-us-east-1/jobs/v2/${stage}/${profile.campaignId}/${profile.configurationHash.slice(7)}/*`)},
        {Sid:'WriteOwnLogs',Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],
          Resource:'arn:aws:logs:us-east-1:000000000000:log-group:/adaptive-rho/dev/scientific-v2/validator:log-stream:*',
          Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},
      ]}}]},
  };
  return {profile, template: {Resources: resources}};
}

function renewalFixture() {
  const {profile, template} = activeFixture();
  const campaignId = 'v2-new-technical-e2e';
  const planDigest = hash('new-plan');
  const target = {...profile, campaignId, scopeHash: hash('new-scope'),
    validator: {...profile.validator, functionArn: profile.validator.functionArn.replace(/:\d+$/, ':9'), codeHash: hash('new-validator')},
    completion: {finalizerArn: profile.completion.finalizerArn.replace(/:\d+$/, ':9'),
      companionVersionArn: profile.completion.companionVersionArn.replace(/:\d+$/, ':9')},
    plan: {...profile.plan, key: `scientific-v2/launch-plans/${campaignId}/${planDigest.slice(7)}.json`,
      version: 'NEW_PLAN_VERSION', sha256: planDigest}};
  const receipts = Object.fromEntries(['controller', 'observer', 'dispatcher'].map(kind => {
    const digest = kind === 'controller' ? hash('repaired-controller-code').slice(7) : hash(`${kind[0].toUpperCase()}${kind.slice(1)}-old-code`).slice(7);
    const prefix = kind === 'dispatcher' ? 'launching-dispatcher' : kind;
    return [kind, {bucket: 'cdk-hnb659fds-assets-000000000000-us-east-1',
      key: `scientific-v2/${prefix}/${digest}.zip`,
      versionId: kind === 'controller' ? 'NEW_CONTROLLER_VERSION' : `OLD_${kind[0].toUpperCase()}${kind.slice(1)}`,
      sha256Base64: Buffer.from(digest, 'hex').toString('base64')}];
  })) as any;
  return {profile, template, target, receipts};
}

test('active registered baseline binds three hosts, validator, and finalizer without authorizing deployment', () => {
  const {profile, template} = activeFixture();
  const result = inspectActiveScientificRebindBaselineV2(template, hash(template), profile.campaignId);
  assert.equal(result.profileHash, hash(profile));
  assert.equal(result.functionLogicalIds.length, 5);
  assert.equal(result.deploymentAuthorized, false);
});

function historicalFixture() {
  const path = resolve(__dirname, '../../artifacts/step14b/adaptive-baseline-f19e9628-344f-4d1f-9132-0b450dfd5464/ExecutionPlane-template.json');
  const template = JSON.parse(readFileSync(path, 'utf8').replaceAll('<ACCOUNT_ID>', '000000000000'));
  for (const kind of ['Controller', 'Observer', 'Dispatcher']) {
    const variables = template.Resources[`ScientificV2${kind}Function`].Properties.Environment.Variables;
    variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH = hash(JSON.parse(variables.SCIENTIFIC_UPSTREAM_PROFILE));
  }
  // Replacing the redacted account marker changes Definition bytes. Keep the
  // normalized fixture's content-addressed version descriptions consistent.
  for (const id of ['ScientificV2FinalizerCompanion', 'ScientificV2ObserverWorkflow', 'ScientificV2LaunchWorkflow'])
    template.Resources[`${id}Version`].Properties.Description = scientificWorkflowVersionDescriptionV2(
      id, template.Resources[id].Properties.Definition);
  return template;
}

test('active workflow continuation changes only three definitions, dependencies and retained version descriptions', () => {
  const account = '000000000000', oldCampaign = 'v2-old-campaign', newCampaign = 'v2-new-campaign';
  const configurationHash = hash('workflow configuration');
  const oldArns = Object.fromEntries(['finalizer', 'observer', 'controller'].map(kind =>
    [kind, `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${kind}:5`])) as any;
  const newArns = Object.fromEntries(['finalizer', 'observer', 'controller'].map(kind =>
    [kind, `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${kind}:6`])) as any;
  const ids = {finalizer: 'NewFinalizerVersion', observer: 'NewObserverVersion', controller: 'NewControllerVersion'};
  const definitions = {
    ScientificV2FinalizerCompanion: finalizerCompanionDefinitionV2({campaignId: oldCampaign, configurationHash, functionArn: oldArns.finalizer}),
    ScientificV2ObserverWorkflow: scientificObserverWorkflowV2(oldArns.observer),
    ScientificV2LaunchWorkflow: scientificLaunchWorkflowV2(oldArns.controller),
  };
  const resources: Record<string, any> = {Unrelated: {Type: 'AWS::S3::Bucket', Properties: {BucketName: 'unchanged'}}};
  for (const [kind, id] of Object.entries(ids)) resources[id] = {Type: 'AWS::Lambda::Version',
    DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
    Properties: {FunctionName: {Ref: `ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`}}};
  for (const [id, definition] of Object.entries(definitions)) {
    resources[id] = {Type: 'AWS::StepFunctions::StateMachine', DependsOn: ['OldVersion'],
      Properties: {StateMachineType: 'STANDARD', Definition: definition, RoleArn: 'unchanged'}};
    resources[`${id}Version`] = {Type: 'AWS::StepFunctions::StateMachineVersion',
      DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
      Properties: {StateMachineArn: {Ref: id}, StateMachineRevisionId: {'Fn::GetAtt': [id, 'StateMachineRevisionId']},
        Description: scientificWorkflowVersionDescriptionV2(id, definition)}};
  }
  const template = {Description: 'unchanged', Resources: resources};
  const run = () => planActiveScientificWorkflowRenewalV2(template, hash(template), oldCampaign, newCampaign,
    configurationHash, oldArns, newArns, ids);
  const projected = run(), after = projected.template as any;
  assert.equal(projected.deployable, false);
  assert.equal(projected.modifiedWorkflowLogicalIds.length, 3);
  assert.deepEqual(after.Resources.Unrelated, resources.Unrelated);
  assert.deepEqual(after.Resources.ScientificV2LaunchWorkflow.DependsOn, [ids.controller]);
  assert.deepEqual(after.Resources.ScientificV2LaunchWorkflow.Properties.Definition, scientificLaunchWorkflowV2(newArns.controller));
  const drift = structuredClone(template);
  drift.Resources.ScientificV2ObserverWorkflow.Properties.Definition = {StartAt: 'unexpected'};
  assert.throws(() => planActiveScientificWorkflowRenewalV2(drift, hash(drift), oldCampaign, newCampaign,
    configurationHash, oldArns, newArns, ids), /old definition mismatch/);
  const unretained = structuredClone(template);
  unretained.Resources.NewControllerVersion.DeletionPolicy = 'Delete';
  assert.throws(() => planActiveScientificWorkflowRenewalV2(unretained, hash(unretained), oldCampaign, newCampaign,
    configurationHash, oldArns, newArns, ids));
  assert.throws(() => planActiveScientificWorkflowRenewalV2(template, hash(template), oldCampaign, newCampaign,
    configurationHash, oldArns, {...newArns, controller: oldArns.controller}, ids), /qualified version not renewed/);
});

test('historical full active template has a consistent campaign-bound host profile', () => {
  const template = historicalFixture();
  const result = inspectActiveScientificRebindBaselineV2(template, hash(template), 'v2-adaptive-acceptance-20260917');
  assert.equal(result.profile.account, '000000000000');
  assert.equal(result.deploymentAuthorized, false);
});

test('historical active template accepts only exact workflow continuation effects', () => {
  const template = historicalFixture();
  const oldArns = {finalizer: 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-finalizer:5',
    observer: 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-observer:4',
    controller: 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-controller:5'};
  const newArns = Object.fromEntries(Object.entries(oldArns).map(([kind, arn]) => [kind, arn.replace(/:\d+$/, ':99')])) as any;
  const newVersionLogicalIds = {finalizer: 'ScientificV2NewFinalizerVersion', observer: 'ScientificV2NewObserverVersion',
    controller: 'ScientificV2NewControllerVersion'};
  for (const [kind, id] of Object.entries(newVersionLogicalIds)) template.Resources[id] = {
    Type: 'AWS::Lambda::Version', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
    Properties: {FunctionName: {Ref: `ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`}},
  };
  const profile = inspectActiveScientificRebindBaselineV2(template, hash(template), 'v2-adaptive-acceptance-20260917').profile;
  const result = planActiveScientificWorkflowRenewalV2(template, hash(template), profile.campaignId,
    'v2-adaptive-e2e-20261009125600', profile.configurationHash, oldArns, newArns, newVersionLogicalIds);
  assert.equal(result.deployable, false);
  assert.equal(result.modifiedWorkflowLogicalIds.length, 3);
});

test('active validator/finalizer projection binds one scope and adds two retained versions',()=>{
  const template=historicalFixture(),old='v2-adaptive-acceptance-20260917',next='v2-adaptive-e2e-20261009125600';
  const scope=hash('next scope'),code=hash('next validator image'),arn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:99';
  const result=planActiveValidatorFinalizerRenewalV2(template,hash(template),old,next,scope,arn,code),after=result.template as any;
  assert.equal(after.Resources.ScientificV2FinalizerFunction.Properties.ReservedConcurrentExecutions,1);
  assert.deepEqual(JSON.parse(after.Resources.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS),
    {campaignId:next,configurationHash:inspectActiveScientificRebindBaselineV2(template,hash(template),old).profile.configurationHash,
      pin:{functionArn:arn,codeHash:code},scopeHash:scope});
  assert.equal(after.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH,scope);
  assert.equal(result.addedVersionLogicalIds.length,2);
  assert(result.addedVersionLogicalIds.every(id=>after.Resources[id].DeletionPolicy==='Retain'&&after.Resources[id].UpdateReplacePolicy==='Retain'));
  assert.equal(result.deployable,false);
  assert.throws(()=>planActiveValidatorFinalizerRenewalV2(template,hash(template),old,next,scope,
    'arn:aws:lambda:us-east-1:000000000000:function:foreign:99',code));
  assert.throws(()=>planActiveValidatorFinalizerRenewalV2(template,hash(template),old,next,scope,arn,
    inspectActiveScientificRebindBaselineV2(template,hash(template),old).profile.validator.codeHash));
  const drift=structuredClone(template);drift.Resources.ScientificV2FinalizerFunction.Properties.MemorySize++;
  assert.throws(()=>planActiveValidatorFinalizerRenewalV2(drift,hash(template),old,next,scope,arn,code),/template hash mismatch/);
});

test('full historical active template can project validator renewal without changing unrelated resources', () => {
  const template = historicalFixture();
  const result = planActiveValidatorRenewalV2(template, hash(template), 'v2-adaptive-acceptance-20260917',
    'v2-new-technical-e2e', hash('historical-new-scope'), hash('historical-new-validator-image'));
  assert.equal(result.deployable, false);
  assert.equal(Object.keys((result.template as any).Resources).length, Object.keys(template.Resources).length + 1);
});

test('full historical active template can project the three-host renewal without touching unrelated resources', () => {
  const template = historicalFixture();
  const old = inspectActiveScientificRebindBaselineV2(template, hash(template), 'v2-adaptive-acceptance-20260917').profile;
  const campaignId = 'v2-new-technical-e2e';
  const planDigest = hash('full-template-plan');
  const target = {...old, campaignId, scopeHash: hash('full-template-scope'),
    validator: {...old.validator, functionArn: old.validator.functionArn.replace(/:\d+$/, ':9'), codeHash: hash('full-template-validator')},
    completion: {finalizerArn: old.completion.finalizerArn.replace(/:\d+$/, ':9'),
      companionVersionArn: old.completion.companionVersionArn.replace(/:\d+$/, ':9')},
    plan: {...old.plan, key: `scientific-v2/launch-plans/${campaignId}/${planDigest.slice(7)}.json`,
      version: 'NEW_PLAN_VERSION', sha256: planDigest}};
  const receipts: Record<string, any> = {};
  for (const kind of ['observer', 'dispatcher']) {
    const code = template.Resources[`ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`].Properties.Code;
    const digest = /\/([a-f0-9]{64})\.zip$/.exec(code.S3Key)?.[1];
    assert(digest);
    receipts[kind] = {bucket: code.S3Bucket, key: code.S3Key, versionId: code.S3ObjectVersion,
      sha256Base64: Buffer.from(digest, 'hex').toString('base64')};
  }
  const controllerDigest = hash('repaired-full-controller-code').slice(7);
  receipts.controller = {bucket: receipts.observer.bucket,
    key: `scientific-v2/controller/${controllerDigest}.zip`, versionId: 'NEW_CONTROLLER_VERSION',
    sha256Base64: Buffer.from(controllerDigest, 'hex').toString('base64')};
  const projection = planActiveRegisteredHostRenewalV2(template, hash(template), old.campaignId, target, receipts as any);
  assert.equal(projection.deployable, false);
  assert.equal(Object.keys((projection.template as any).Resources).length, Object.keys(template.Resources).length + 3);
});

test('foreign campaign or changed template hash is rejected', () => {
  const {profile, template} = activeFixture();
  assert.throws(() => inspectActiveScientificRebindBaselineV2(template, hash(template), 'v2-new-campaign'));
  assert.throws(() => inspectActiveScientificRebindBaselineV2(template, hash('different'), profile.campaignId));
});

test('offline validator renewal changes image/scope and exact campaign artifact reads', () => {
  const {profile, template} = activeFixture();
  const result = planActiveValidatorRenewalV2(template, hash(template), profile.campaignId,
    'v2-new-technical-e2e', hash('new-scope'), hash('new-validator-image'));
  assert.equal(result.deployable, false);
  const resources = (result.template as any).Resources;
  assert.equal(resources.ScientificV2ValidatorFunction.Properties.ReservedConcurrentExecutions, 1);
  assert.equal(resources[result.addedVersionLogicalId].DeletionPolicy, 'Retain');
  assert.deepEqual(result.modifiedRuntimeIamLogicalIds,['ScientificV2ValidatorRole']);
  const read=result.validatorRuntimeIamExpected as any;
  assert.equal(read.Statement[0].Resource.length,6);
  assert(read.Statement[0].Resource.every((arn:string)=>arn.includes('/v2-new-technical-e2e/')));
  assert.deepEqual(resources.ScientificV2ControllerFunction, template.Resources.ScientificV2ControllerFunction);
});

test('offline validator renewal rejects validator role identity, trust, action, or policy inventory drift',()=>{
  const {profile,template}=activeFixture();
  for(const mutate of [
    (role:any)=>role.Properties.RoleName='other',
    (role:any)=>role.Properties.AssumeRolePolicyDocument.Statement[0].Principal.Service='ec2.amazonaws.com',
    (role:any)=>role.Properties.Policies[0].PolicyDocument.Statement[0].Action.push('s3:GetObject'),
    (role:any)=>role.Properties.Policies.push(structuredClone(role.Properties.Policies[0])),
  ]){
    const changed=structuredClone(template),role=(changed.Resources as any).ScientificV2ValidatorRole;mutate(role);
    assert.throws(()=>planActiveValidatorRenewalV2(changed,hash(changed),profile.campaignId,
      'v2-new-technical-e2e',hash('new-scope'),hash('new-validator-image')));
  }
});

test('recovery validator renewal may adopt the exact live immutable image while changing only scope',()=>{
  const {profile,template}=activeFixture();
  const targetConfiguration=hash('renewed-campaign-configuration');
  const result=planActiveValidatorRenewalV2(template,hash(template),profile.campaignId,
    'v2-new-technical-e2e',hash('new-scope'),profile.validator.codeHash,true,targetConfiguration);
  const before=(template.Resources as any).ScientificV2ValidatorFunction.Properties;
  const after=(result.template as any).Resources.ScientificV2ValidatorFunction.Properties;
  assert.deepEqual(after.Code,before.Code);assert.equal(after.Environment.Variables.VALIDATOR_CODE_HASH,profile.validator.codeHash);
  assert.notEqual(after.Environment.Variables.VALIDATOR_SCOPE_HASH,before.Environment.Variables.VALIDATOR_SCOPE_HASH);
  const resources=(result.validatorRuntimeIamExpected as any).Statement[0].Resource as string[];
  assert.equal(resources.length,6);
  assert(resources.every(arn=>arn.includes(`/v2-new-technical-e2e/${targetConfiguration.slice(7)}/`)));
  assert(resources.every(arn=>!arn.includes(`/${profile.configurationHash.slice(7)}/`)));
});

test('recovery validator renewal rejects omitted, baseline, mixed, or malformed target configuration bindings',()=>{
  const {profile,template}=activeFixture(),campaign='v2-new-technical-e2e',scope=hash('new-scope');
  assert.throws(()=>planActiveValidatorRenewalV2(template,hash(template),profile.campaignId,
    campaign,scope,profile.validator.codeHash,true),/explicit target configuration hash/);
  assert.throws(()=>planActiveValidatorRenewalV2(template,hash(template),profile.campaignId,
    campaign,scope,profile.validator.codeHash,true,'sha256:bad'),/invalid target configuration hash/);
  // Regression from the 2026-11-06 E2E: the live policy used the stale
  // 124e53... prefix while the launch plan/workflow used 20e421....
  const stale='sha256:124e53bf270bff315f74596fff535b0af1d39b1cd710febdf3ba9080d46fe98e';
  const target='sha256:20e421b33b8fcf0576b18866694519604df4d3c01f32ac8d0e33a7e8c353ea4d';
  const result=planActiveValidatorRenewalV2(template,hash(template),profile.campaignId,
    campaign,scope,profile.validator.codeHash,true,target);
  const resources=(result.validatorRuntimeIamExpected as any).Statement[0].Resource as string[];
  const mixed=structuredClone(result.validatorRuntimeIamExpected as any);
  mixed.Statement[0].Resource=resources.map((arn,index)=>index===0
    ?arn.replace(target.slice(7),stale.slice(7)):arn);
  assert.throws(()=>assertValidatorRuntimeIamBindingV2(mixed,profile.account,campaign,target),
    /do not match the exact campaign configuration/);
});

test('validator configuration chain requires one campaign/configuration across policy, plan, routing and workflow',()=>{
  const {profile,template}=activeFixture(),campaign='v2-new-technical-e2e';
  const configurationHash='sha256:20e421b33b8fcf0576b18866694519604df4d3c01f32ac8d0e33a7e8c353ea4d';
  const result=planActiveValidatorRenewalV2(template,hash(template),profile.campaignId,campaign,
    hash('new-scope'),profile.validator.codeHash,true,configurationHash);
  const bound={campaignId:campaign,configurationHash};
  const input={account:profile.account,campaignId:campaign,configurationHash,
    validatorRuntimeIam:result.validatorRuntimeIamExpected,launchPlan:{...bound},routingProfile:{...bound},
    routingLaunch:{...bound},workflowInput:{...bound}};
  assert.doesNotThrow(()=>assertValidatorConfigurationChainV2(input));
  for(const field of ['launchPlan','routingProfile','routingLaunch','workflowInput']as const){
    const changed=structuredClone(input);changed[field].configurationHash=
      'sha256:124e53bf270bff315f74596fff535b0af1d39b1cd710febdf3ba9080d46fe98e';
    assert.throws(()=>assertValidatorConfigurationChainV2(changed),new RegExp(`${field} configuration mismatch`));
  }
});

for (const issue of ['old scope', 'old image', 'same campaign', 'image drift', 'concurrency drift']) {
  test(`offline validator renewal rejects ${issue}`, () => {
    const {profile, template} = activeFixture();
    let campaign = 'v2-new-technical-e2e', scope = hash('new-scope'), image = hash('new-validator-image');
    switch (issue) {
      case 'old scope': scope = profile.scopeHash; break;
      case 'old image': image = profile.validator.codeHash; break;
      case 'same campaign': campaign = profile.campaignId; break;
      case 'image drift': (template.Resources as any).ScientificV2ValidatorFunction.Properties.Code.ImageUri = 'other'; break;
      case 'concurrency drift': (template.Resources as any).ScientificV2ValidatorFunction.Properties.ReservedConcurrentExecutions = 0; break;
    }
    assert.throws(() => planActiveValidatorRenewalV2(template, hash(template), profile.campaignId, campaign, scope, image));
  });
}

test('offline active host renewal modifies only three profiles/controller code and adds three retained versions', () => {
  const {profile, template, target, receipts} = renewalFixture();
  const projected = planActiveRegisteredHostRenewalV2(template, hash(template), profile.campaignId, target, receipts);
  assert.equal(projected.deploymentAuthorized, false);
  assert.equal(projected.deployable, false);
  assert.deepEqual(projected.removed, []);
  assert.equal(Object.keys(projected.addedVersionLogicalIds).length, 3);
  assert.deepEqual(projected.modifiedFunctionLogicalIds, ['ScientificV2ControllerFunction', 'ScientificV2ObserverFunction', 'ScientificV2DispatcherFunction']);
  const after = (projected.template as any).Resources;
  for (const kind of ['controller', 'observer', 'dispatcher'] as const) {
    const version = after[projected.addedVersionLogicalIds[kind]];
    assert.equal(version.DeletionPolicy, 'Retain');
    assert.equal(version.UpdateReplacePolicy, 'Retain');
    assert.equal(version.Type, 'AWS::Lambda::Version');
    const id = `ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`;
    assert.equal(after[id].Properties.ReservedConcurrentExecutions, 1);
    if (kind !== 'controller') assert.deepEqual(after[id].Properties.Code, (template.Resources as any)[id].Properties.Code);
  }
  assert.deepEqual(after.ScientificV2ValidatorFunction, template.Resources.ScientificV2ValidatorFunction);
  assert.deepEqual(after.ScientificV2FinalizerFunction, template.Resources.ScientificV2FinalizerFunction);
});

for (const kind of ['unchanged controller code', 'observer code drift', 'partial receipts', 'same scope', 'same campaign', 'baseline drift']) {
  test(`offline host renewal rejects ${kind}`, () => {
    const {profile, template, target, receipts} = renewalFixture();
    switch (kind) {
      case 'unchanged controller code': receipts.controller = {...receipts.observer,
        key: (template.Resources as any).ScientificV2ControllerFunction.Properties.Code.S3Key,
        versionId: 'OLD_Controller',
        sha256Base64: Buffer.from(hash('Controller-old-code').slice(7), 'hex').toString('base64')}; break;
      case 'observer code drift': receipts.observer.key = receipts.observer.key.replace('scientific-v2/observer/', 'scientific-v2/controller/'); break;
      case 'partial receipts': delete receipts.dispatcher; break;
      case 'same scope': target.scopeHash = profile.scopeHash; break;
      case 'same campaign': target.campaignId = profile.campaignId; break;
      case 'baseline drift': (template.Resources as any).ScientificV2ObserverFunction.Properties.ReservedConcurrentExecutions = 0; break;
    }
    assert.throws(() => planActiveRegisteredHostRenewalV2(template, hash(template), profile.campaignId, target, receipts));
  });
}

for (const name of ['partial profile', 'changed profile', 'inactive host', 'extra host variable',
  'changed finalizer', 'changed validator']) {
  test(`active rebind gate rejects ${name}`, () => {
    const {profile, template} = activeFixture();
    const resources = template.Resources as Record<string, any>;
    const observer = resources.ScientificV2ObserverFunction.Properties;
    switch (name) {
      case 'partial profile': delete observer.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH; break;
      case 'changed profile': observer.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE = '{}'; break;
      case 'inactive host': observer.ReservedConcurrentExecutions = 0; break;
      case 'extra host variable': observer.Environment.Variables.EXTRA = 'value'; break;
      case 'changed finalizer': resources.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS = '{}'; break;
      case 'changed validator': resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH = hash('other'); break;
    }
    assert.throws(() => inspectActiveScientificRebindBaselineV2(template, hash(template), profile.campaignId));
  });
}
