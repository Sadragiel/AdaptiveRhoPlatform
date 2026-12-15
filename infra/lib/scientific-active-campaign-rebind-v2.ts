/** Read-only, offline gate for planning a campaign rebind from the already
 * active registered-host baseline. This does not compose or authorize a
 * CloudFormation update, registry mutation, funding, or workflow start. */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {contentHash} from './cloud-worker-contract.js';
import {parseScientificUpstreamProfileV2, scientificUpstreamKinds, type ScientificUpstreamProfileV2} from './scientific-upstream-registry-v2.js';
import type {UpstreamZipReceiptV2} from './scientific-upstream-deployment-v2.js';
import {scientificWorkflowVersionDescriptionV2} from './scientific-upstream-deployment-v2.js';
import {finalizerCompanionDefinitionV2} from './scientific-finalizer-companion-v2.js';
import {scientificObserverWorkflowV2} from './scientific-observer-workflow-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {projectScientificPilotLaunchV2,projectScientificPilotObserverV2} from './scientific-pilot-window-projection-v2.js';
import {assertScientificPilotTimingMatchV2,requireScientificPilotTimingV2,type ScientificPilotTimingBindingV2} from './scientific-pilot-timing-v2.js';
import {scientificCompanionRolePolicyV2} from './scientific-companion-resources-v2.js';
import {finalizerIamV2} from './scientific-finalizer-iam-v2.js';
import {scientificStagesV2, scientificWorkKeyV2} from './scientific-work-contract-v2.js';

const hash = (value: unknown) => contentHash(Buffer.from(JSON.stringify(value)));
const title = (value: string) => value[0].toUpperCase() + value.slice(1);
const activeKinds = ['Validator', 'Finalizer', ...scientificUpstreamKinds.map(title)] as const;

export function assertValidatorRuntimeIamBindingV2(document:unknown,account:string,campaignId:string,
  configurationHash:string){
  assert.match(account,/^[0-9]{12}$/);assert.match(campaignId,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);
  assert.match(configurationHash,/^sha256:[a-f0-9]{64}$/);
  const policy=document as any;assert.equal(policy?.Version,'2012-10-17');assert(Array.isArray(policy?.Statement));
  const read=policy.Statement.find((statement:any)=>statement?.Sid==='ReadVersionedCampaignArtifacts');
  assert(read,'validator read statement missing');assert.equal(read.Effect,'Allow');
  assert.deepEqual(read.Action,['s3:GetObjectVersion']);
  const bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`;
  assert.deepEqual(read.Resource,scientificStagesV2.map(stage=>
    `arn:aws:s3:::${bucket}/${scientificWorkKeyV2(campaignId,configurationHash,stage)}/*`),
  'validator artifact reads do not match the exact campaign configuration');
}

export function assertValidatorConfigurationChainV2(input:{account:string;campaignId:string;configurationHash:string;
  validatorRuntimeIam:unknown;launchPlan:{campaignId:string;configurationHash:string};
  routingProfile:{campaignId:string;configurationHash:string};routingLaunch:{campaignId:string;configurationHash:string};
  workflowInput:{campaignId:string;configurationHash:string}}){
  const {account,campaignId,configurationHash}=input;
  assertValidatorRuntimeIamBindingV2(input.validatorRuntimeIam,account,campaignId,configurationHash);
  for(const [label,value]of Object.entries({launchPlan:input.launchPlan,routingProfile:input.routingProfile,
    routingLaunch:input.routingLaunch,workflowInput:input.workflowInput})){
    assert.equal(value.campaignId,campaignId,`${label} campaign mismatch`);
    assert.equal(value.configurationHash,configurationHash,`${label} configuration mismatch`);
  }
}

export interface ActiveScientificRebindBaselineV2 {
  templateHash: string;
  campaignId: string;
  profileHash: string;
  profile: ScientificUpstreamProfileV2;
  functionLogicalIds: readonly string[];
  deploymentAuthorized: false;
}

export function inspectActiveScientificRebindBaselineV2(
  template: unknown,
  expectedTemplateHash: string,
  expectedCampaignId: string,
): ActiveScientificRebindBaselineV2 {
  assert.match(expectedTemplateHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(hash(template), expectedTemplateHash, 'template hash mismatch');
  assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(expectedCampaignId));
  const resources = (template as {Resources?: Record<string, any>})?.Resources;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));

  let profileRaw: string | undefined;
  let profileHash: string | undefined;
  for (const kind of scientificUpstreamKinds) {
    const id = `ScientificV2${title(kind)}Function`;
    const resource: any = resources[id];
    assert.equal(resource?.Type, 'AWS::Lambda::Function', `${id} missing`);
    assert.equal(resource.Properties?.ReservedConcurrentExecutions, 1, `${id} not active`);
    const variables = resource.Properties?.Environment?.Variables;
    assert.deepEqual(Object.keys(variables ?? {}).sort(), ['SCIENTIFIC_UPSTREAM_PROFILE', 'SCIENTIFIC_UPSTREAM_PROFILE_HASH']);
    const raw = variables.SCIENTIFIC_UPSTREAM_PROFILE;
    const pin = variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH;
    const parsed = parseScientificUpstreamProfileV2(raw, pin);
    assert.equal(parsed.campaignId, expectedCampaignId, `${id} foreign campaign`);
    if (profileRaw !== undefined) {
      assert.equal(raw, profileRaw, `${id} profile differs`);
      assert.equal(pin, profileHash, `${id} profile hash differs`);
    } else {
      profileRaw = raw;
      profileHash = pin;
    }
  }
  assert(profileRaw && profileHash);
  const profile = parseScientificUpstreamProfileV2(profileRaw, profileHash);

  for (const kind of activeKinds) {
    const id = `ScientificV2${kind}Function`;
    assert.equal(resources[id]?.Type, 'AWS::Lambda::Function', `${id} missing`);
    assert.equal(resources[id].Properties?.ReservedConcurrentExecutions, 1, `${id} not active`);
  }
  const finalizer = resources.ScientificV2FinalizerFunction.Properties.Environment?.Variables;
  assert.deepEqual(Object.keys(finalizer ?? {}), ['SCIENTIFIC_FINALIZER_PINS']);
  const finalizerPins = JSON.parse(finalizer.SCIENTIFIC_FINALIZER_PINS);
  assert.deepEqual(finalizerPins, {
    campaignId: profile.campaignId,
    configurationHash: profile.configurationHash,
    pin: profile.validator,
    scopeHash: profile.scopeHash,
  }, 'finalizer does not match registered profile');
  const validator = resources.ScientificV2ValidatorFunction.Properties.Environment?.Variables;
  assert.equal(validator?.VALIDATOR_SCOPE_HASH, profile.scopeHash, 'validator scope differs');
  assert.equal(validator?.VALIDATOR_CODE_HASH, profile.validator.codeHash, 'validator code differs');

  return {
    templateHash: expectedTemplateHash,
    campaignId: expectedCampaignId,
    profileHash,
    profile,
    functionLogicalIds: activeKinds.map(kind => `ScientificV2${kind}Function`),
    deploymentAuthorized: false,
  };
}

export interface ActiveRegisteredHostRenewalV2 {
  template: unknown;
  beforeTemplateHash: string;
  afterTemplateHash: string;
  addedVersionLogicalIds: Record<'controller' | 'observer' | 'dispatcher', string>;
  modifiedFunctionLogicalIds: readonly string[];
  renewedCodeLogicalIds?: readonly string[];
  codeRenewalMode?: 'pilot-collector-repair';
  removed: readonly [];
  deployable: false;
  deploymentAuthorized: false;
}

export interface ActiveValidatorRenewalV2 {
  template: unknown;
  beforeTemplateHash: string;
  afterTemplateHash: string;
  modifiedFunctionLogicalId: 'ScientificV2ValidatorFunction';
  modifiedRuntimeIamLogicalIds: readonly ['ScientificV2ValidatorRole'];
  validatorRuntimeIamExpected: unknown;
  addedVersionLogicalId: string;
  deployable: false;
  deploymentAuthorized: false;
}

export interface ActiveFinalizerRenewalV2 {
  template: unknown;
  beforeTemplateHash: string;
  afterTemplateHash: string;
  modifiedFunctionLogicalIds: readonly ['ScientificV2ValidatorFunction','ScientificV2FinalizerFunction'];
  modifiedRuntimeIamLogicalIds: readonly ['ScientificV2ValidatorRole'];
  addedVersionLogicalIds: readonly [string,string];
  deployable: false;
  deploymentAuthorized: false;
}

/** Stage 2 of the executable active path. Stage 1 must have produced and
 * read back the validator's qualified ARN; it is never predicted here. */
export function planActiveFinalizerAfterValidatorV2(
  template: unknown, expectedTemplateHash: string, oldCampaignId: string,
  newCampaignId: string, newScopeHash: string, newValidatorCodeHash: string,
  validatorVersionArn: string, validatorVersionLogicalId: string,
  newConfigurationHash?: string,
  roleBaselineScope?:{campaignId:string;configurationHash:string;validatorArn:string},
  finalizerCodeReceipt?:UpstreamZipReceiptV2,
) {
  assert.equal(hash(template), expectedTemplateHash, 'template hash mismatch');
  const resources = (template as any)?.Resources as Record<string, any>;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));
  const vars = resources.ScientificV2ControllerFunction?.Properties?.Environment?.Variables;
  const old = parseScientificUpstreamProfileV2(vars?.SCIENTIFIC_UPSTREAM_PROFILE, vars?.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
  const configurationHash=newConfigurationHash??old.configurationHash;
  assert.match(configurationHash,/^sha256:[a-f0-9]{64}$/);
  assert.equal(old.campaignId, oldCampaignId);
  assert.notEqual(newCampaignId, oldCampaignId);
  assert.match(newScopeHash, /^sha256:[a-f0-9]{64}$/);
  assert.match(newValidatorCodeHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_SCOPE_HASH, newScopeHash);
  assert.equal(resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_CODE_HASH, newValidatorCodeHash);
  assert.equal(resources.ScientificV2ValidatorFunction?.Properties?.Code?.ImageUri,
    `${old.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${newValidatorCodeHash}`);
  assert.match(validatorVersionArn, new RegExp(`^arn:aws:lambda:us-east-1:${old.account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]*$`));
  assert.notEqual(validatorVersionArn, old.validator.functionArn);
  const validatorVersion = resources[validatorVersionLogicalId];
  assert.equal(validatorVersion?.Type, 'AWS::Lambda::Version');
  assert.equal(validatorVersion?.DeletionPolicy, 'Retain');
  assert.equal(validatorVersion?.UpdateReplacePolicy, 'Retain');
  assert.deepEqual(validatorVersion?.Properties?.FunctionName, {Ref:'ScientificV2ValidatorFunction'});
  const id = 'ScientificV2FinalizerFunction', roleId='ScientificV2FinalizerRole', before = resources[id];
  assert.equal(before?.Type, 'AWS::Lambda::Function');
  assert.equal(before.Properties.ReservedConcurrentExecutions, 1);
  assert.deepEqual(Object.keys(before.Properties.Environment?.Variables ?? {}), ['SCIENTIFIC_FINALIZER_PINS']);
  assert.deepEqual(JSON.parse(before.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS),
    {campaignId: old.campaignId, configurationHash: old.configurationHash,
      pin: old.validator, scopeHash: old.scopeHash});
  const pins = {campaignId: newCampaignId, configurationHash,
    pin: {functionArn: validatorVersionArn, codeHash: newValidatorCodeHash}, scopeHash: newScopeHash};
  const next: any = structuredClone(template);
  next.Resources[id].Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS = JSON.stringify(pins);
  const role=resources[roleId];assert.equal(role?.Type,'AWS::IAM::Role');
  const roleScope=roleBaselineScope??{campaignId:old.campaignId,configurationHash:old.configurationHash,
    validatorArn:old.validator.functionArn};
  assert.deepEqual(role.Properties?.Policies,[{PolicyName:'ScientificFinalizationOnly',
    PolicyDocument:finalizerIamV2(old.account,roleScope.campaignId,roleScope.configurationHash,roleScope.validatorArn)}],
  'old finalizer role policy mismatch');
  next.Resources[roleId].Properties.Policies=[{PolicyName:'ScientificFinalizationOnly',
    PolicyDocument:finalizerIamV2(old.account,newCampaignId,configurationHash,validatorVersionArn)}];
  const currentCode=before.Properties.Code;
  assert(/\/([a-f0-9]{64})\.zip$/.test(currentCode?.S3Key),'finalizer baseline code must stay digest-pinned');
  const code=finalizerCodeReceipt?checkedCode(finalizerCodeReceipt,'finalizer',old.account):currentCode;
  const match = /\/([a-f0-9]{64})\.zip$/.exec(code?.S3Key);
  assert(match, 'finalizer code must stay digest-pinned');
  if(finalizerCodeReceipt)next.Resources[id].Properties.Code=code;
  const versionId = `ScientificV2CampaignFinalizerVersion${hash({newCampaignId,pins,code}).slice(7,23)}`;
  assert(!Object.hasOwn(next.Resources, versionId));
  next.Resources[versionId] = {Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
    Properties:{FunctionName:{Ref:id},CodeSha256:Buffer.from(match[1],'hex').toString('base64'),
      Description:`Scientific finalizer campaign ${hash(pins)}`}};
  const expected = structuredClone(before);
  expected.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS = JSON.stringify(pins);
  if(finalizerCodeReceipt)expected.Properties.Code=code;
  assert.deepEqual(next.Resources[id],expected,'finalizer changed outside campaign pins or exact code receipt');
  for (const [key,value] of Object.entries(resources))
    if (key !== id&&key!==roleId) assert.deepEqual(next.Resources[key], value, `unreviewed resource: ${key}`);
  assert.equal(Object.keys(next.Resources).length, Object.keys(resources).length + 1);
  for (const key of Object.keys(template as object)) if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key]);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    modifiedFunctionLogicalId: 'ScientificV2FinalizerFunction' as const, addedVersionLogicalId: versionId,
    modifiedRuntimeIamLogicalIds:['ScientificV2FinalizerRole'] as const,
    ...(finalizerCodeReceipt?{finalizerZipReceipt:{key:finalizerCodeReceipt.key,versionId:finalizerCodeReceipt.versionId,
      sha256:'sha256:'+Buffer.from(finalizerCodeReceipt.sha256Base64,'base64').toString('hex')}}:{}),
    deployable: false as const, deploymentAuthorized: false as const};
}

export interface ActiveScientificWorkflowRenewalV2 {
  template: unknown;
  beforeTemplateHash: string;
  afterTemplateHash: string;
  modifiedWorkflowLogicalIds: readonly string[];
  retainedVersionReplacementLogicalIds: readonly string[];
  modifiedRuntimeIamLogicalIds?: readonly string[];
  versionOnlyRecovery?: true;
  alreadyComplete?: true;
  deployable: false;
  deploymentAuthorized: false;
}

/** Transitional stage after the combined validator/finalizer update. The old
 * host profile remains sealed until the new companion version is observed. */
export function planActiveFinalizerCompanionRenewalV2(
  template: unknown, expectedTemplateHash: string, oldCampaignId: string,
  newCampaignId: string, configurationHash: string, newFinalizerArn: string,
  finalizerVersionLogicalId: string, allowConfigurationRenewal=false,
  roleBaselineScope?:{campaignId:string;functionArn:string},
): ActiveScientificWorkflowRenewalV2 {
  assert.equal(hash(template), expectedTemplateHash, 'template hash mismatch');
  const resources = (template as any)?.Resources as Record<string, any>;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));
  const oldProfile = parseScientificUpstreamProfileV2(
    resources.ScientificV2ControllerFunction?.Properties?.Environment?.Variables?.SCIENTIFIC_UPSTREAM_PROFILE,
    resources.ScientificV2ControllerFunction?.Properties?.Environment?.Variables?.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
  assert.equal(oldProfile.campaignId, oldCampaignId);
  if(allowConfigurationRenewal)assert.notEqual(oldProfile.configurationHash,configurationHash);
  else assert.equal(oldProfile.configurationHash, configurationHash);
  assert.notEqual(newCampaignId, oldCampaignId);
  const pins = JSON.parse(resources.ScientificV2FinalizerFunction?.Properties?.Environment?.Variables?.SCIENTIFIC_FINALIZER_PINS);
  assert.equal(pins.campaignId, newCampaignId);
  assert.equal(pins.configurationHash, configurationHash);
  assert.equal(pins.scopeHash, resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_SCOPE_HASH);
  assert.equal(pins.pin.codeHash, resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_CODE_HASH);
  assert.match(pins.pin.functionArn, new RegExp(`^arn:aws:lambda:us-east-1:${oldProfile.account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]*$`));
  assert.notEqual(pins.pin.functionArn, oldProfile.validator.functionArn);
  assert.match(newFinalizerArn, new RegExp(`^arn:aws:lambda:us-east-1:${oldProfile.account}:function:adaptive-rho-dev-scientific-finalizer:[1-9][0-9]*$`));
  assert.notEqual(newFinalizerArn, oldProfile.completion.finalizerArn);
  assert.equal(resources[finalizerVersionLogicalId]?.Type, 'AWS::Lambda::Version');
  assert.equal(resources[finalizerVersionLogicalId]?.DeletionPolicy, 'Retain');
  assert.equal(resources[finalizerVersionLogicalId]?.UpdateReplacePolicy, 'Retain');
  assert.deepEqual(resources[finalizerVersionLogicalId]?.Properties?.FunctionName, {Ref:'ScientificV2FinalizerFunction'});
  const id = 'ScientificV2FinalizerCompanion', roleId='ScientificV2FinalizerCompanionRole';
  const machine = resources[id], version = resources[`${id}Version`];
  const before = finalizerCompanionDefinitionV2({campaignId: oldCampaignId, configurationHash:oldProfile.configurationHash,
    functionArn: oldProfile.completion.finalizerArn});
  const after = finalizerCompanionDefinitionV2({campaignId: newCampaignId, configurationHash,
    functionArn: newFinalizerArn});
  assert.equal(machine?.Type, 'AWS::StepFunctions::StateMachine');
  assert.equal(version?.Type, 'AWS::StepFunctions::StateMachineVersion');
  assert.equal(version.DeletionPolicy, 'Retain');
  assert.equal(version.UpdateReplacePolicy, 'Retain');
  const next: any = structuredClone(template);
  const roleScope=roleBaselineScope??{campaignId:oldCampaignId,functionArn:oldProfile.completion.finalizerArn};
  const oldRolePolicy=scientificCompanionRolePolicyV2(oldProfile.account,{...roleScope,
    configurationHash:oldProfile.configurationHash});
  const newRolePolicy=scientificCompanionRolePolicyV2(oldProfile.account,{campaignId:newCampaignId,
    configurationHash,functionArn:newFinalizerArn});
  assert.equal(resources[roleId]?.Type,'AWS::IAM::Role');
  if(isDeepStrictEqual(machine.Properties?.Definition,after)){
    assert.deepEqual(machine.DependsOn,[finalizerVersionLogicalId],'materialized companion dependency mismatch');
    assert.deepEqual(resources[roleId]?.Properties?.Policies,[newRolePolicy],
      'materialized companion role policy mismatch');
    const oldDescription=scientificWorkflowVersionDescriptionV2(id,before),targetDescription=scientificWorkflowVersionDescriptionV2(id,after);
    if(version.Properties?.Description===targetDescription)
      return {template:next,beforeTemplateHash:expectedTemplateHash,afterTemplateHash:expectedTemplateHash,
        modifiedWorkflowLogicalIds:[],retainedVersionReplacementLogicalIds:[],alreadyComplete:true,
        deployable:false,deploymentAuthorized:false};
    assert.equal(version.Properties?.Description,oldDescription,'materialized companion version description mismatch');
    next.Resources[`${id}Version`].Properties.Description=targetDescription;
    for(const [key,value] of Object.entries(resources))
      if(key!==`${id}Version`)assert.deepEqual(next.Resources[key],value,`unreviewed recovery resource: ${key}`);
    assert.deepEqual(Object.keys(next.Resources).sort(),Object.keys(resources).sort());
    for(const key of Object.keys(template as object))if(key!=='Resources')assert.deepEqual(next[key],(template as any)[key]);
    return {template:next,beforeTemplateHash:expectedTemplateHash,afterTemplateHash:hash(next),
      modifiedWorkflowLogicalIds:[],retainedVersionReplacementLogicalIds:[`${id}Version`],
      versionOnlyRecovery:true,deployable:false,deploymentAuthorized:false};
  }
  assert.deepEqual(machine.Properties?.Definition, before, 'old companion definition mismatch');
  assert.equal(version.Properties?.Description, scientificWorkflowVersionDescriptionV2(id, before));
  assert.deepEqual(resources[roleId]?.Properties?.Policies,[oldRolePolicy],'old companion role policy mismatch');
  next.Resources[roleId].Properties.Policies=[newRolePolicy];
  next.Resources[id].Properties.Definition = after;
  next.Resources[id].DependsOn = [finalizerVersionLogicalId];
  next.Resources[`${id}Version`].Properties.Description = scientificWorkflowVersionDescriptionV2(id, after);
  for (const [key, value] of Object.entries(resources))
    if (key !== id && key !== `${id}Version`&&key!==roleId) assert.deepEqual(next.Resources[key], value, `unreviewed resource: ${key}`);
  assert.deepEqual(Object.keys(next.Resources).sort(), Object.keys(resources).sort());
  for (const key of Object.keys(template as object)) if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key]);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    modifiedWorkflowLogicalIds: [id], retainedVersionReplacementLogicalIds: [`${id}Version`],
    modifiedRuntimeIamLogicalIds:[roleId],
    deployable: false, deploymentAuthorized: false};
}

/** Offline continuation after the new Lambda versions have been read back.
 * The supplied qualified ARNs are still external evidence, not proof of AWS
 * publication. In particular this projection never authorizes deployment. */
export function planActiveScientificWorkflowRenewalV2(
  template: unknown, expectedTemplateHash: string, oldCampaignId: string,
  newCampaignId: string, configurationHash: string,
  oldArns: {finalizer: string; observer: string; controller: string},
  newArns: {finalizer: string; observer: string; controller: string},
  newVersionLogicalIds: {finalizer: string; observer: string; controller: string},
): ActiveScientificWorkflowRenewalV2 {
  assert.equal(hash(template), expectedTemplateHash, 'template hash mismatch');
  assert.notEqual(oldCampaignId, newCampaignId, 'campaign did not change');
  assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(newCampaignId));
  assert.match(configurationHash, /^sha256:[a-f0-9]{64}$/);
  const resources = (template as any)?.Resources as Record<string, any>;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));
  const next: any = structuredClone(template);
  const workflows = [
    {id: 'ScientificV2FinalizerCompanion', kind: 'finalizer',
      before: finalizerCompanionDefinitionV2({campaignId: oldCampaignId, configurationHash, functionArn: oldArns.finalizer}),
      after: finalizerCompanionDefinitionV2({campaignId: newCampaignId, configurationHash, functionArn: newArns.finalizer})},
    {id: 'ScientificV2ObserverWorkflow', kind: 'observer', before: scientificObserverWorkflowV2(oldArns.observer),
      after: scientificObserverWorkflowV2(newArns.observer)},
    {id: 'ScientificV2LaunchWorkflow', kind: 'controller', before: scientificLaunchWorkflowV2(oldArns.controller),
      after: scientificLaunchWorkflowV2(newArns.controller)},
  ] as const;
  for (const {id, kind, before, after} of workflows) {
    const oldArn = oldArns[kind], newArn = newArns[kind];
    assert.match(oldArn, /^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-(?:finalizer|observer|controller):[1-9][0-9]{0,8}$/);
    assert.match(newArn, new RegExp(`^arn:aws:lambda:us-east-1:${oldArn.split(':')[4]}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]{0,8}$`));
    assert.notEqual(newArn, oldArn, `${kind} qualified version not renewed`);
    const functionId = `ScientificV2${title(kind)}Function`;
    const newVersionId = newVersionLogicalIds[kind];
    assert.equal(resources[newVersionId]?.Type, 'AWS::Lambda::Version', `${kind} retained version missing`);
    assert.equal(resources[newVersionId]?.DeletionPolicy, 'Retain');
    assert.equal(resources[newVersionId]?.UpdateReplacePolicy, 'Retain');
    assert.deepEqual(resources[newVersionId]?.Properties?.FunctionName, {Ref: functionId});
    const machine = resources[id], version = resources[`${id}Version`];
    assert.equal(machine?.Type, 'AWS::StepFunctions::StateMachine');
    assert.equal(machine.Properties?.StateMachineType, 'STANDARD');
    assert.deepEqual(machine.Properties?.Definition, before, `${id} old definition mismatch`);
    assert.equal(version?.Type, 'AWS::StepFunctions::StateMachineVersion');
    assert.equal(version.DeletionPolicy, 'Retain');
    assert.equal(version.UpdateReplacePolicy, 'Retain');
    assert.deepEqual(version.Properties?.StateMachineArn, {Ref: id});
    assert.deepEqual(version.Properties?.StateMachineRevisionId, {'Fn::GetAtt': [id, 'StateMachineRevisionId']});
    assert.equal(version.Properties?.Description, scientificWorkflowVersionDescriptionV2(id, before));
    next.Resources[id].Properties.Definition = after;
    next.Resources[id].DependsOn = [newVersionId];
    next.Resources[`${id}Version`].Properties.Description = scientificWorkflowVersionDescriptionV2(id, after);
    const expectedMachine = structuredClone(machine);
    expectedMachine.Properties.Definition = after;
    expectedMachine.DependsOn = [newVersionId];
    assert.deepEqual(next.Resources[id], expectedMachine, `${id} unrelated machine change`);
    const expectedVersion = structuredClone(version);
    expectedVersion.Properties.Description = scientificWorkflowVersionDescriptionV2(id, after);
    assert.deepEqual(next.Resources[`${id}Version`], expectedVersion, `${id} unrelated version change`);
  }
  const allowed = new Set(workflows.flatMap(({id}) => [id, `${id}Version`]));
  for (const [id, resource] of Object.entries(resources))
    if (!allowed.has(id)) assert.deepEqual(next.Resources[id], resource, `unreviewed resource change: ${id}`);
  assert.deepEqual(Object.keys(next.Resources).sort(), Object.keys(resources).sort());
  for (const key of Object.keys(template as object))
    if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key], `unreviewed template field: ${key}`);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    modifiedWorkflowLogicalIds: workflows.map(({id}) => id),
    retainedVersionReplacementLogicalIds: workflows.map(({id}) => `${id}Version`),
    deployable: false, deploymentAuthorized: false};
}

/** Compose the validator and finalizer scope together after a newly qualified
 * validator version is actually observed. Returning the whole projection
 * avoids a temporary finalizer/validator scope mismatch in the template. */
export function planActiveValidatorFinalizerRenewalV2(
  template: unknown,
  expectedTemplateHash: string,
  oldCampaignId: string,
  newCampaignId: string,
  newScopeHash: string,
  validatorVersionArn: string,
  validatorCodeHash: string,
): ActiveFinalizerRenewalV2 {
  const baseline=inspectActiveScientificRebindBaselineV2(template,expectedTemplateHash,oldCampaignId);
  assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(newCampaignId));
  assert.notEqual(newCampaignId,oldCampaignId);
  for(const digest of [newScopeHash,validatorCodeHash])assert.match(digest,/^sha256:[a-f0-9]{64}$/);
  assert.notEqual(newScopeHash,baseline.profile.scopeHash);
  assert.notEqual(validatorCodeHash,baseline.profile.validator.codeHash);
  assert.match(validatorVersionArn,new RegExp(`^arn:aws:lambda:us-east-1:${baseline.profile.account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]{0,8}$`));
  assert.notEqual(validatorVersionArn,baseline.profile.validator.functionArn);
  const validator=planActiveValidatorRenewalV2(template,expectedTemplateHash,oldCampaignId,
    newCampaignId,newScopeHash,validatorCodeHash);
  const next:any=structuredClone(validator.template),oldResources=(template as any).Resources as Record<string,unknown>;
  const id='ScientificV2FinalizerFunction',before=(oldResources[id] as any),after=next.Resources[id];
  assert.equal(before.Type,'AWS::Lambda::Function');
  assert.equal(before.Properties.ReservedConcurrentExecutions,1);
  assert.deepEqual(Object.keys(before.Properties.Environment.Variables),['SCIENTIFIC_FINALIZER_PINS']);
  const pins={campaignId:newCampaignId,configurationHash:baseline.profile.configurationHash,
    pin:{functionArn:validatorVersionArn,codeHash:validatorCodeHash},scopeHash:newScopeHash};
  after.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS=JSON.stringify(pins);
  const oldCode=before.Properties.Code;
  assert.equal(typeof oldCode?.S3Key,'string');
  const match=/\/([a-f0-9]{64})\.zip$/.exec(oldCode.S3Key);assert(match,'finalizer code must stay digest-pinned');
  const versionId=`ScientificV2CampaignFinalizerVersion${hash({newCampaignId,pins,oldCode}).slice(7,23)}`;
  assert(!Object.hasOwn(next.Resources,versionId));
  next.Resources[versionId]={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
    Properties:{FunctionName:{Ref:id},CodeSha256:Buffer.from(match[1],'hex').toString('base64'),
      Description:`Scientific finalizer campaign ${hash(pins)}`}};
  const expected=structuredClone(before);expected.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS=JSON.stringify(pins);
  assert.deepEqual(after,expected,'finalizer changed outside campaign pins');
  for(const [resourceId,resource]of Object.entries(oldResources))if(resourceId!==id&&resourceId!=='ScientificV2ValidatorFunction'&&resourceId!=='ScientificV2ValidatorRole')
    assert.deepEqual(next.Resources[resourceId],resource,`unreviewed resource change: ${resourceId}`);
  for(const key of Object.keys(template as object))if(key!=='Resources')assert.deepEqual(next[key],(template as any)[key]);
  assert.equal(Object.keys(next.Resources).length,Object.keys(oldResources).length+2);
  return {template:next,beforeTemplateHash:expectedTemplateHash,afterTemplateHash:hash(next),
    modifiedFunctionLogicalIds:['ScientificV2ValidatorFunction',id],
    modifiedRuntimeIamLogicalIds:['ScientificV2ValidatorRole'],
    addedVersionLogicalIds:[validator.addedVersionLogicalId,versionId],deployable:false,deploymentAuthorized:false};
}

/** The image is normally renewed. A recovery caller may explicitly adopt the
 * already-live immutable digest while rebinding only the campaign scope. */
export function planActiveValidatorRenewalV2(
  template: unknown,
  expectedTemplateHash: string,
  oldCampaignId: string,
  newCampaignId: string,
  newScopeHash: string,
  newImageDigest: string,
  allowSameVerifiedImage = false,
  targetConfigurationHash?: string,
): ActiveValidatorRenewalV2 {
  const baseline = inspectActiveScientificRebindBaselineV2(template, expectedTemplateHash, oldCampaignId);
  assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(newCampaignId));
  assert.notEqual(newCampaignId, oldCampaignId);
  for (const value of [newScopeHash, newImageDigest]) assert.match(value, /^sha256:[a-f0-9]{64}$/);
  if(allowSameVerifiedImage)assert(targetConfigurationHash,
    'recovery validator renewal requires an explicit target configuration hash');
  const configurationHash=targetConfigurationHash??baseline.profile.configurationHash;
  assert.match(configurationHash,/^sha256:[a-f0-9]{64}$/,'invalid target configuration hash');
  assert.notEqual(newScopeHash, baseline.profile.scopeHash);
  if(!allowSameVerifiedImage)assert.notEqual(newImageDigest, baseline.profile.validator.codeHash);
  else assert.equal(newImageDigest,baseline.profile.validator.codeHash,'adopted validator image differs from live profile');
  const oldResources = (template as any).Resources as Record<string, unknown>;
  const next: any = structuredClone(template);
  const id = 'ScientificV2ValidatorFunction';
  const before = (oldResources[id] as any).Properties;
  const after = next.Resources[id].Properties;
  assert.equal(before.PackageType, 'Image');
  const expectedOldUri = `${baseline.profile.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${baseline.profile.validator.codeHash}`;
  assert.equal(before.Code?.ImageUri, expectedOldUri, 'validator image baseline drift');
  assert.equal(before.Environment?.Variables?.VALIDATOR_BUCKET_OWNER, baseline.profile.account);
  after.Code = {ImageUri: `${baseline.profile.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${newImageDigest}`};
  after.Environment.Variables.VALIDATOR_SCOPE_HASH = newScopeHash;
  after.Environment.Variables.VALIDATOR_CODE_HASH = newImageDigest;
  assert.equal(after.ReservedConcurrentExecutions, 1);
  const roleId = 'ScientificV2ValidatorRole';
  const currentRole = next.Resources[roleId], oldRole=(oldResources[roleId] as any);
  assert.equal(currentRole?.Type, 'AWS::IAM::Role');
  assert.equal(currentRole.Properties?.RoleName, 'adaptive-rho-dev-scientific-validator');
  assert.deepEqual(currentRole.Properties?.AssumeRolePolicyDocument,
    {Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
    'validator role trust drift');
  assert(Array.isArray(currentRole.Properties?.Policies));
  assert.equal(currentRole.Properties.Policies.length,1,'unexpected validator inline policy inventory');
  const policy=currentRole.Properties.Policies[0],document=policy?.PolicyDocument;
  assert.equal(policy?.PolicyName,'ReadOnlyScientificValidation');
  assert.equal(document?.Version,'2012-10-17');
  assert(Array.isArray(document?.Statement));assert.equal(document.Statement.length,2);
  const read=document.Statement.find((statement:any)=>statement?.Sid==='ReadVersionedCampaignArtifacts');
  const logs=document.Statement.find((statement:any)=>statement?.Sid==='WriteOwnLogs');
  assert(read&&logs,'validator policy statement missing');
  assert.deepEqual(read.Effect,'Allow');assert.deepEqual(read.Action,['s3:GetObjectVersion']);
  const bucket=`adaptive-rho-dev-artifacts-${baseline.profile.account}-us-east-1`;
  const resources=scientificStagesV2.map(stage=>
    `arn:aws:s3:::${bucket}/${scientificWorkKeyV2(newCampaignId,configurationHash,stage)}/*`);
  const renewedDocument={Version:'2012-10-17',Statement:[{...structuredClone(read),Resource:resources},structuredClone(logs)]};
  assertValidatorRuntimeIamBindingV2(renewedDocument,baseline.profile.account,newCampaignId,configurationHash);
  currentRole.Properties.Policies=[{PolicyName:'ReadOnlyScientificValidation',PolicyDocument:renewedDocument}];
  const roleWithoutPolicies=(resource:any)=>{const copy=structuredClone(resource);delete copy.Properties.Policies;return copy;};
  assert.deepEqual(roleWithoutPolicies(currentRole),roleWithoutPolicies(oldRole),'validator role identity or trust drift');
  const versionId = `ScientificV2CampaignValidatorVersion${hash({newCampaignId, newScopeHash, newImageDigest}).slice(7, 23)}`;
  assert(!Object.hasOwn(next.Resources, versionId));
  next.Resources[versionId] = {Type: 'AWS::Lambda::Version', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
    Properties: {FunctionName: {Ref: id}, Description: `Scientific validator campaign ${hash({newCampaignId, newScopeHash, newImageDigest})}`}};
  for (const [resourceId, resource] of Object.entries(oldResources))
    if (resourceId !== id && resourceId !== roleId)
      assert.deepEqual(next.Resources[resourceId], resource, `unreviewed resource change: ${resourceId}`);
  for (const key of Object.keys(template as object)) if (key !== 'Resources')
    assert.deepEqual(next[key], (template as any)[key], `unreviewed template field: ${key}`);
  assert.equal(Object.keys(next.Resources).length, Object.keys(oldResources).length + 1);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    modifiedFunctionLogicalId: id, modifiedRuntimeIamLogicalIds:[roleId],
    validatorRuntimeIamExpected:structuredClone(renewedDocument),
    addedVersionLogicalId: versionId, deployable: false, deploymentAuthorized: false};
}

function checkedCode(receipt: UpstreamZipReceiptV2, kind: 'controller' | 'observer' | 'dispatcher' | 'finalizer', account: string) {
  const digest = Buffer.from(receipt.sha256Base64, 'base64');
  assert.equal(digest.length, 32, `${kind} code digest length`);
  assert.equal(digest.toString('base64'), receipt.sha256Base64, `${kind} code digest encoding`);
  assert.equal(receipt.bucket, `cdk-hnb659fds-assets-${account}-us-east-1`);
  assert.equal(receipt.key, `scientific-v2/${kind === 'dispatcher' ? 'launching-dispatcher' : kind}/${digest.toString('hex')}.zip`);
  assert(typeof receipt.versionId === 'string' && receipt.versionId.length > 0 && receipt.versionId.length <= 1024
    && !['null', 'PENDING', 'UNPUBLISHED'].includes(receipt.versionId)
    && !/[\x00-\x1f\x7f]/.test(receipt.versionId));
  return {S3Bucket: receipt.bucket, S3Key: receipt.key, S3ObjectVersion: receipt.versionId};
}

/** First offline phase only. Qualified version numbers are intentionally not
 * predicted: CloudFormation must publish and read them back before workflow
 * or routing plans can be finalized. */
export function planActiveRegisteredHostRenewalV2(
  template: unknown,
  expectedTemplateHash: string,
  oldCampaignId: string,
  newProfile: ScientificUpstreamProfileV2,
  codeReceipts: Record<'controller' | 'observer' | 'dispatcher', UpstreamZipReceiptV2>,
): ActiveRegisteredHostRenewalV2 {
  const baseline = inspectActiveScientificRebindBaselineV2(template, expectedTemplateHash, oldCampaignId);
  const target = parseScientificUpstreamProfileV2(JSON.stringify(newProfile), hash(newProfile));
  assert.deepEqual(Object.keys(codeReceipts).sort(), [...scientificUpstreamKinds].sort());
  assert.notEqual(target.campaignId, baseline.campaignId);
  assert.equal(target.account, baseline.profile.account);
  assert.equal(target.configurationHash, baseline.profile.configurationHash);
  assert.notEqual(target.scopeHash, baseline.profile.scopeHash, 'campaign scope must be renewed');
  assert.notDeepEqual(target.validator, baseline.profile.validator, 'validator pin must be renewed');
  assert.notDeepEqual(target.completion, baseline.profile.completion, 'completion pins must be renewed');
  assert.notEqual(target.plan.key, baseline.profile.plan.key);
  assert.notEqual(target.plan.version, baseline.profile.plan.version);
  const next: any = structuredClone(template);
  const versions = {} as Record<'controller' | 'observer' | 'dispatcher', string>;
  const modified: string[] = [];
  for (const kind of scientificUpstreamKinds) {
    const id = `ScientificV2${title(kind)}Function`;
    const before = (template as any).Resources[id];
    const after = next.Resources[id];
    const code = checkedCode(codeReceipts[kind], kind, target.account);
    if (kind === 'controller') assert.notDeepEqual(before.Properties.Code, code, 'controller repair code not changed');
    else assert.deepEqual(before.Properties.Code, code, `${kind} code must be unchanged`);
    after.Properties.Code = code;
    after.Properties.Environment = {Variables: {
      SCIENTIFIC_UPSTREAM_PROFILE: JSON.stringify(target),
      SCIENTIFIC_UPSTREAM_PROFILE_HASH: hash(target),
    }};
    assert.equal(after.Properties.ReservedConcurrentExecutions, 1);
    const versionId = `ScientificV2Campaign${title(kind)}Version${hash({kind, profile: target, code}).slice(7, 23)}`;
    assert(!Object.hasOwn(next.Resources, versionId), `${kind} version already planned`);
    next.Resources[versionId] = {
      Type: 'AWS::Lambda::Version',
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {FunctionName: {Ref: id}, CodeSha256: codeReceipts[kind].sha256Base64,
        Description: `Scientific registered ${kind}; campaign=${target.campaignId}`},
    };
    versions[kind] = versionId;
    modified.push(id);
  }
  const oldResources = (template as any).Resources as Record<string, unknown>;
  for (const [id, resource] of Object.entries(oldResources)) {
    if (!modified.includes(id)) assert.deepEqual(next.Resources[id], resource, `unreviewed resource change: ${id}`);
  }
  for (const key of Object.keys(template as object)) if (key !== 'Resources')
    assert.deepEqual(next[key], (template as any)[key], `unreviewed template field: ${key}`);
  assert.equal(Object.keys(next.Resources).length, Object.keys(oldResources).length + 3);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    addedVersionLogicalIds: versions, modifiedFunctionLogicalIds: modified, removed: [], deployable: false,
    deploymentAuthorized: false};
}

/** The old three-host profile is deliberately still present here; validator,
 * finalizer and companion have already moved to their observed new versions. */
export function planActiveRegisteredHostsAfterCompanionV2(
  template: unknown, expectedTemplateHash: string, oldCampaignId: string,
  newProfile: ScientificUpstreamProfileV2,
  codeReceipts: Record<'controller' | 'observer' | 'dispatcher', UpstreamZipReceiptV2>,
  codeRenewalMode: false | true | 'all' | 'pilot-collector-repair' = false,
  allowConfigurationRenewal=false,
  allowSameCampaignPlanRecovery=false,
): ActiveRegisteredHostRenewalV2 {
  assert.equal(hash(template), expectedTemplateHash, 'template hash mismatch');
  const resources = (template as any)?.Resources as Record<string, any>;
  assert(resources && typeof resources === 'object' && !Array.isArray(resources));
  const target = parseScientificUpstreamProfileV2(JSON.stringify(newProfile), hash(newProfile));
  assert.deepEqual(Object.keys(codeReceipts).sort(), [...scientificUpstreamKinds].sort());
  let oldRaw: string | undefined, oldHash: string | undefined;
  for (const kind of scientificUpstreamKinds) {
    const id = `ScientificV2${title(kind)}Function`, variables = resources[id]?.Properties?.Environment?.Variables;
    assert.equal(resources[id]?.Type, 'AWS::Lambda::Function');
    assert.equal(resources[id].Properties.ReservedConcurrentExecutions, 1);
    assert.deepEqual(Object.keys(variables ?? {}).sort(), ['SCIENTIFIC_UPSTREAM_PROFILE', 'SCIENTIFIC_UPSTREAM_PROFILE_HASH']);
    if (oldRaw === undefined) {oldRaw = variables.SCIENTIFIC_UPSTREAM_PROFILE; oldHash = variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH;}
    else {assert.equal(variables.SCIENTIFIC_UPSTREAM_PROFILE, oldRaw); assert.equal(variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH, oldHash);}
  }
  const old = parseScientificUpstreamProfileV2(oldRaw!, oldHash!);
  assert.equal(old.campaignId, oldCampaignId);
  if(allowSameCampaignPlanRecovery){
    assert.equal(target.campaignId,oldCampaignId,'plan recovery campaign changed');
    assert.equal(target.configurationHash,old.configurationHash,'plan recovery configuration changed');
    assert.deepEqual(target.validator,old.validator,'plan recovery validator changed');
    assert.deepEqual(target.completion,old.completion,'plan recovery completion changed');
    assert.equal(target.scopeHash,old.scopeHash,'plan recovery scope changed');
    assert.notDeepEqual(target.plan,old.plan,'plan recovery did not change the launch plan');
  }else assert.notEqual(target.campaignId, oldCampaignId);
  assert.equal(target.account, old.account);
  if(allowSameCampaignPlanRecovery)assert.equal(target.configurationHash,old.configurationHash);
  else if(allowConfigurationRenewal)assert.notEqual(target.configurationHash,old.configurationHash);
  else assert.equal(target.configurationHash, old.configurationHash);
  assert.equal(target.scopeHash, resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_SCOPE_HASH);
  assert.equal(target.validator.codeHash, resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables?.VALIDATOR_CODE_HASH);
  const pins = JSON.parse(resources.ScientificV2FinalizerFunction?.Properties?.Environment?.Variables?.SCIENTIFIC_FINALIZER_PINS);
  assert.equal(pins.campaignId, target.campaignId);
  assert.equal(pins.scopeHash, target.scopeHash);
  assert.deepEqual(pins.pin, target.validator);
  assert.equal(pins.configurationHash, target.configurationHash);
  assert.deepEqual(resources.ScientificV2FinalizerCompanion?.Properties?.Definition,
    finalizerCompanionDefinitionV2({campaignId: target.campaignId, configurationHash: target.configurationHash,
      functionArn: target.completion.finalizerArn}));
  assert.equal(resources.ScientificV2FinalizerCompanionVersion?.Properties?.Description,
    scientificWorkflowVersionDescriptionV2('ScientificV2FinalizerCompanion',
      resources.ScientificV2FinalizerCompanion.Properties.Definition));
  if(!allowSameCampaignPlanRecovery){assert.notDeepEqual(target.validator, old.validator);assert.notDeepEqual(target.completion, old.completion);}
  assert.notEqual(target.plan.key, old.plan.key);
  assert.notEqual(target.plan.version, old.plan.version);
  const collectorRepair=codeRenewalMode==='pilot-collector-repair';
  if(collectorRepair){
    assert(old.campaignId.startsWith('v2-pilot-')&&target.campaignId.startsWith('v2-pilot-'));
    assert(allowConfigurationRenewal&&!allowSameCampaignPlanRecovery);
  }
  const next: any = structuredClone(template), versions = {} as Record<'controller'|'observer'|'dispatcher', string>;
  const modified: string[] = [], renewedCode: string[] = [];
  for (const kind of scientificUpstreamKinds) {
    const id = `ScientificV2${title(kind)}Function`, before = resources[id], after = next.Resources[id];
    const code = checkedCode(codeReceipts[kind], kind, target.account);
    if (codeRenewalMode === 'all'||(collectorRepair&&kind!=='dispatcher')){
      assert.notDeepEqual(before.Properties.Code, code, `${kind} timeout-repair code did not renew`);
      renewedCode.push(id);
    }
    else if (kind === 'controller') {
      if (codeRenewalMode)
        assert.deepEqual(before.Properties.Code, code, 'controller code changed during exact repaired-code reuse');
      else assert.notDeepEqual(before.Properties.Code, code, 'controller code did not renew');
    }
    else assert.deepEqual(before.Properties.Code, code, `${kind} code changed`);
    after.Properties.Code = code;
    after.Properties.Environment = {Variables: {SCIENTIFIC_UPSTREAM_PROFILE: JSON.stringify(target),
      SCIENTIFIC_UPSTREAM_PROFILE_HASH: hash(target)}};
    const versionId = `ScientificV2Campaign${title(kind)}Version${hash({kind, profile: target, code}).slice(7,23)}`;
    assert(!Object.hasOwn(next.Resources, versionId));
    next.Resources[versionId] = {Type: 'AWS::Lambda::Version', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain',
      Properties: {FunctionName: {Ref:id}, CodeSha256: codeReceipts[kind].sha256Base64,
        Description: `Scientific registered ${kind}; campaign=${target.campaignId}`}};
    versions[kind] = versionId; modified.push(id);
  }
  for (const [id, resource] of Object.entries(resources))
    if (!modified.includes(id)) assert.deepEqual(next.Resources[id], resource, `unreviewed resource: ${id}`);
  assert.equal(Object.keys(next.Resources).length, Object.keys(resources).length + 3);
  for (const key of Object.keys(template as object)) if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key]);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    addedVersionLogicalIds: versions, modifiedFunctionLogicalIds: modified, removed: [],
    ...(renewedCode.length?{renewedCodeLogicalIds:renewedCode}:{}),
    ...(collectorRepair?{codeRenewalMode:'pilot-collector-repair' as const}:{}),
    deployable: false, deploymentAuthorized: false};
}

/** After the registered hosts are observed, only the observer and launch
 * workflows remain. The companion was already replaced in the earlier stage. */
export function planActiveRemainingScientificWorkflowsV2(
  template: unknown, expectedTemplateHash: string, oldCampaignId: string,
  newCampaignId: string, oldArns: {observer:string;controller:string},
  newArns: {observer:string;controller:string},
  newVersionLogicalIds: {observer:string;controller:string},
  pilotTiming?: ScientificPilotTimingBindingV2,
  priorPilotTiming?: ScientificPilotTimingBindingV2,
): ActiveScientificWorkflowRenewalV2 {
  const baseline = inspectActiveScientificRebindBaselineV2(template, expectedTemplateHash, newCampaignId);
  assert.notEqual(oldCampaignId, newCampaignId);
  const isPilot = newCampaignId.startsWith('v2-pilot-');
  assert.equal(Boolean(pilotTiming), isPilot, 'pilot timing required only for a scientific pilot');
  if (pilotTiming) {
    assert.equal(pilotTiming.version, '14B.pilot-timing.3', 'guarded pilot timing required');
    assert.equal(baseline.profile.schemaVersion, '14B.scientific-upstream-profile.2', 'registered pilot profile required');
    assertScientificPilotTimingMatchV2(pilotTiming, baseline.profile.pilotTiming, newCampaignId, baseline.profile.configurationHash);
  }
  const resources = (template as any).Resources as Record<string, any>;
  assert.deepEqual(resources.ScientificV2FinalizerCompanion?.Properties?.Definition,
    finalizerCompanionDefinitionV2({campaignId: newCampaignId,
      configurationHash: baseline.profile.configurationHash,
      functionArn: baseline.profile.completion.finalizerArn}));
  assert.equal(resources.ScientificV2FinalizerCompanionVersion?.Properties?.Description,
    scientificWorkflowVersionDescriptionV2('ScientificV2FinalizerCompanion',
      resources.ScientificV2FinalizerCompanion.Properties.Definition));
  if(priorPilotTiming){
    assert(oldCampaignId.startsWith('v2-pilot-')&&pilotTiming,'prior timing is only for a pilot-to-pilot cutover');
    assert.equal(priorPilotTiming.version,'14B.pilot-timing.3');
    requireScientificPilotTimingV2(priorPilotTiming,oldCampaignId);
    assert.notEqual(priorPilotTiming.timing.configurationHash,baseline.profile.configurationHash);
    assert.deepEqual({...pilotTiming.timing,campaign:oldCampaignId,configurationHash:priorPilotTiming.timing.configurationHash},
      priorPilotTiming.timing,'pilot workflow timing drift');
  }
  const next: any = structuredClone(template);
  const workflows = [
    {id:'ScientificV2ObserverWorkflow', kind:'observer', before:priorPilotTiming
        ? projectScientificPilotObserverV2(oldArns.observer,baseline.profile.account,priorPilotTiming.timing)
        : scientificObserverWorkflowV2(oldArns.observer),
      after:pilotTiming
        ? projectScientificPilotObserverV2(newArns.observer, baseline.profile.account, pilotTiming.timing)
        : scientificObserverWorkflowV2(newArns.observer)},
    {id:'ScientificV2LaunchWorkflow', kind:'controller', before:priorPilotTiming
        ? projectScientificPilotLaunchV2(oldArns.controller,baseline.profile.account,priorPilotTiming.timing)
        : scientificLaunchWorkflowV2(oldArns.controller),
      after:pilotTiming
        ? projectScientificPilotLaunchV2(newArns.controller, baseline.profile.account, pilotTiming.timing)
        : scientificLaunchWorkflowV2(newArns.controller)},
  ] as const;
  for (const {id,kind,before,after} of workflows) {
    assert.match(oldArns[kind], new RegExp(`^arn:aws:lambda:us-east-1:${baseline.profile.account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*$`));
    assert.match(newArns[kind], new RegExp(`^arn:aws:lambda:us-east-1:${baseline.profile.account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*$`));
    assert.notEqual(oldArns[kind], newArns[kind]);
    const newVersionId = newVersionLogicalIds[kind];
    assert.equal(resources[newVersionId]?.Type, 'AWS::Lambda::Version');
    assert.equal(resources[newVersionId]?.DeletionPolicy, 'Retain');
    assert.equal(resources[newVersionId]?.UpdateReplacePolicy, 'Retain');
    assert.deepEqual(resources[newVersionId]?.Properties?.FunctionName, {Ref:`ScientificV2${title(kind)}Function`});
    const machine = resources[id], version = resources[`${id}Version`];
    assert.equal(machine?.Type, 'AWS::StepFunctions::StateMachine');
    assert.deepEqual(machine.Properties?.Definition, before);
    assert.equal(version?.Type, 'AWS::StepFunctions::StateMachineVersion');
    assert.equal(version.DeletionPolicy, 'Retain'); assert.equal(version.UpdateReplacePolicy, 'Retain');
    assert.equal(version.Properties?.Description, scientificWorkflowVersionDescriptionV2(id,before));
    next.Resources[id].Properties.Definition = after;
    next.Resources[id].DependsOn = [newVersionId];
    next.Resources[`${id}Version`].Properties.Description = scientificWorkflowVersionDescriptionV2(id,after);
  }
  const allowed = new Set(workflows.flatMap(({id}) => [id, `${id}Version`]));
  for (const [id, value] of Object.entries(resources))
    if (!allowed.has(id)) assert.deepEqual(next.Resources[id], value, `unreviewed resource: ${id}`);
  assert.deepEqual(Object.keys(next.Resources).sort(), Object.keys(resources).sort());
  for (const key of Object.keys(template as object)) if (key !== 'Resources') assert.deepEqual(next[key], (template as any)[key]);
  return {template: next, beforeTemplateHash: expectedTemplateHash, afterTemplateHash: hash(next),
    modifiedWorkflowLogicalIds: workflows.map(({id})=>id),
    retainedVersionReplacementLogicalIds: workflows.map(({id})=>`${id}Version`),
    deployable: false, deploymentAuthorized: false};
}
