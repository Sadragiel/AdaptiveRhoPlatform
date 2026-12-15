import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {assertResearchFastPathTemplateQuota} from './research-fast-path-template-quota.js';
import {assertResearchFastPathRuntimeIam} from './research-fast-path-runtime-iam.js';
import {finalizerIamV2} from './scientific-finalizer-iam-v2.js';
import {scientificCompanionRolePolicyV2} from './scientific-companion-resources-v2.js';
import {scientificStagesV2,parseScientificWorkV2,scientificWorkKeyV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import {scientificLaunchRequestV2} from './scientific-launch-request-v2.js';
import {assertScientificPilotTimingMatchV2} from './scientific-pilot-timing-v2.js';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2,scientificUpstreamRegistryKeyV2}
 from './scientific-upstream-registry-v2.js';
import {scientificUpstreamPoliciesV2} from './scientific-upstream-policies-v2.js';
import {renewScientificWorkerIam} from './scientific-worker-iam-renewal.js';
import {resolveScientificPilotParentPolicyV2} from './scientific-pilot-window-projection-v2.js';
import type {buildPilotOperatorPacketV2} from './pilot-operator-packet.js';
import type {PilotExposureV2} from './scientific-pilot-financial-gate-v2.js';
import type {OperatorReadV2} from './scientific-operator-preflight-v2.js';

type Packet=ReturnType<typeof buildPilotOperatorPacketV2>;
const sha=/^sha256:[a-f0-9]{64}$/;
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const table='adaptive-rho-dev-control-metadata';
const watchdogRule='adaptive-rho-dev-execution-watchdog-tick';
const title=(word:string)=>word[0].toUpperCase()+word.slice(1);
const region={ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'};

export interface PilotLiveReadinessV2 {
 watchdogArn:string;
 watchdogImageDigest:string;
 exposure:PilotExposureV2;
}

function stringItem(item:unknown){
 assert(item&&typeof item==='object'&&!Array.isArray(item),'pilot routing row is absent');
 return Object.fromEntries(Object.entries(item).map(([key,value])=>{
  assert(value&&typeof value==='object'&&Object.keys(value).length===1&&typeof value.S==='string','invalid pilot routing attributes');
  return [key,value.S];
 }));
}

function policyDocument(value:any){
 if(typeof value==='string')return JSON.parse(value.startsWith('{')?value:decodeURIComponent(value));
 assert(value?.Version==='2012-10-17'&&Array.isArray(value.Statement),'IAM policy document missing');
 return value;
}

export function assertPilotTaskDefinitionV2(packet:Pick<Packet, 'launch'> & {plan:{budget:{launch:{deadline:number}}}},
 stage:ScientificStageV2,definition:any){
 const p=packet.launch,definitionPin=p.stages[stage];
 const ancestors=scientificStagesV2.slice(0,scientificStagesV2.indexOf(stage));
 const work=parseScientificWorkV2(JSON.stringify({schema_version:'2.0.0',experiment_id:p.campaignId,configuration_hash:p.configurationHash,
  task_class:stage,task_token:'preflight-local-token',dependencies:ancestors.map(s=>({
   stage:s,experiment_id:p.campaignId,configuration_hash:p.configurationHash,
   key:scientificWorkKeyV2(p.campaignId,p.configurationHash,s)+'/manifest.json',version_id:'preflight-local',sha256:p.configurationHash,
  }))}),stage);
 for(const settings of definitionPin.settings){
  scientificLaunchRequestV2(work,'preflight','00000000-0000-4000-8000-000000000000',{
   version:'14B.scientific-dispatch.2',cluster:`arn:aws:ecs:us-east-1:${p.account}:cluster/adaptive-rho-dev-execution`,
   task_definition:definitionPin.taskDefinition,image_digest:definitionPin.imageDigest,code_revision:definitionPin.codeRevision,
   deadline:packet.plan.budget.launch.deadline,settings,
  },p.configurationHash,p.network,definition,true);
 }
}

export function assertPilotReadinessPinsV2(value:unknown,account:string):PilotLiveReadinessV2{
 const p=value as PilotLiveReadinessV2;
 assert(p&&typeof p==='object'&&!Array.isArray(p));
 assert.deepEqual(Object.keys(p).sort(),['exposure','watchdogArn','watchdogImageDigest']);
 assert.match(account,/^\d{12}$/);
 assert.match(p.watchdogArn,new RegExp('^arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]*$'));
 assert.match(p.watchdogImageDigest,sha);
 assert(p.exposure&&typeof p.exposure==='object'&&!Array.isArray(p.exposure));
 return p;
}

export function assertPilotRoutingAndPoliciesV2(
 packet:Packet,execution:any,route:unknown,control:any,
){
 const p=packet.launch,b=packet.plan.budget,resources=execution?.Resources;
 assert(resources&&control?.Resources);
 for(const [plane,template] of Object.entries({ExecutionPlane:execution,ControlPlane:control})){
  assert.equal(hash(template),packet.deployment.templates[plane as 'ExecutionPlane'|'ControlPlane'],'pilot stack template drift');
  assertResearchFastPathTemplateQuota(template);
 }
 const profileVars=resources.ScientificV2DispatcherFunction?.Properties?.Environment?.Variables;
 const profile=parseScientificUpstreamProfileV2(profileVars?.SCIENTIFIC_UPSTREAM_PROFILE,profileVars?.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
 for(const kind of ['dispatcher','controller','observer']){
  const resource=resources['ScientificV2'+title(kind)+'Function'];
  assert.deepEqual(resource?.Properties?.Environment?.Variables,profileVars,'sealed host profiles differ');
  const version=packet.deployment.functions.find(f=>String(f.FunctionArn).includes(':function:adaptive-rho-dev-scientific-'+kind+':'));
  assert(version&&typeof version.CodeSha256==='string','reviewed ZIP code hash absent');
  const environment=version.Environment as {Variables:unknown}|undefined;
  assert.deepEqual(environment?.Variables,profileVars,'qualified host revision differs from template profile');
 }
 assert.equal(profile.schemaVersion,'14B.scientific-upstream-profile.2');
 assert.equal(profile.account,p.account);
 assert.equal(profile.campaignId,p.campaignId);
 assert.equal(profile.configurationHash,p.configurationHash);
 assertScientificPilotTimingMatchV2(profile.pilotTiming,p.pilotTiming,p.campaignId,p.configurationHash);
 assert.deepEqual(profile.plan,b.launch.plan);
 assert.deepEqual(profile.validator,{functionArn:b.validator.functionArn,codeHash:b.validator.codeHash});
 assert.equal(profile.scopeHash,b.validator.scopeHash);
 assert.equal(profile.completion.finalizerArn,b.validator.finalizer.functionArn);
 assert(packet.deployment.workflows.some(w=>w.stateMachineArn===profile.completion.companionVersionArn),'companion workflow receipt missing');
 const binding=readScientificUpstreamRegistryItemV2(profile,stringItem(route));
 const dispatcher=packet.deployment.functions.find(f=>String(f.FunctionArn).includes(':function:adaptive-rho-dev-scientific-dispatcher:'))!;
 assert.equal(binding.dispatcher.dispatcherArn,dispatcher.FunctionArn);
 assert.equal(binding.dispatcher.observer.availableMicroUsd,b.observerAvailableMicroUsd);
 assert.deepEqual(binding.launch,b.launch,'sealed route differs from funded launch plan');

 const expected=scientificUpstreamPoliciesV2(profile,binding,p);
 assertResearchFastPathRuntimeIam(execution,expected);
 const validator=resources.ScientificV2ValidatorFunction?.Properties?.Environment?.Variables;
 assert.equal(validator?.VALIDATOR_SCOPE_HASH,profile.scopeHash,'validator scope hash drift');
 assert.equal(validator?.VALIDATOR_CODE_HASH,b.validator.codeHash,'validator image hash drift');
 const validatorReceipt=packet.deployment.functions.find(f=>f.FunctionArn===b.validator.functionArn);
 const validatorEnv=(validatorReceipt?.Environment as {Variables?:unknown}|undefined)?.Variables;
 assert.deepEqual(validatorEnv,validator,'qualified validator environment drift');
 const finalizer=packet.deployment.functions.find(f=>f.FunctionArn===profile.completion.finalizerArn);
 const finalizerVars=(finalizer?.Environment as {Variables?:Record<string,string>}|undefined)?.Variables;
 assert.deepEqual(finalizerVars,resources.ScientificV2FinalizerFunction?.Properties?.Environment?.Variables);
 assert.deepEqual(JSON.parse(finalizerVars?.SCIENTIFIC_FINALIZER_PINS??'null'),{
  campaignId:p.campaignId,configurationHash:p.configurationHash,scopeHash:profile.scopeHash,pin:profile.validator,
 },'qualified finalizer scope drift');

 const inline=(resource:any,roleName:string,policyName:string)=>{
  assert.equal(resource?.Type,'AWS::IAM::Role');assert.equal(resource.Properties.RoleName,roleName);
  const match=resource.Properties.Policies?.filter((policy:any)=>policy.PolicyName===policyName);
  assert.equal(match?.length,1,'expected role policy is missing or duplicated');
  return {roleName,policyName,document:policyDocument(match[0].PolicyDocument)};
 };
 const inlinePolicies=[
  inline(resources.ScientificV2DispatcherRole,'adaptive-rho-dev-scientific-dispatcher','ScopedScientificObservation'),
  inline(resources.ScientificV2ObserverRole,'adaptive-rho-dev-scientific-observer','ScopedScientificObservation'),
  inline(resources.ScientificV2ObserverWorkflowRole,'adaptive-rho-dev-scientific-observer-workflow','InvokePinnedObserver'),
  inline(resources.ScientificV2LaunchWorkflowRole,'adaptive-rho-dev-scientific-launch-workflow','BoundedScientificLaunch'),
 ];
 const finalizerPolicy=inline(resources.ScientificV2FinalizerRole,'adaptive-rho-dev-scientific-finalizer','ScientificFinalizationOnly');
 assert.deepEqual(finalizerPolicy.document,finalizerIamV2(p.account,p.campaignId,p.configurationHash,b.validator.functionArn),'finalizer scope changed');
 inlinePolicies.push(finalizerPolicy);
 const companionExpected=scientificCompanionRolePolicyV2(p.account,{
  campaignId:p.campaignId,configurationHash:p.configurationHash,functionArn:b.validator.finalizer.functionArn,
 });
 const companion=inline(resources.ScientificV2FinalizerCompanionRole,'adaptive-rho-dev-scientific-finalizer-companion',companionExpected.PolicyName);
 assert.deepEqual(companion.document,companionExpected.PolicyDocument,'companion scope changed');
 inlinePolicies.push(companion);
 const worker=renewScientificWorkerIam(execution,p.account,p.campaignId,p.configurationHash);
 for(const stage of scientificStagesV2){
  const id='ScientificV2'+title(stage)+'Role';
  const role=inline(resources[id],'adaptive-rho-dev-scientific-'+stage+'-v2','ScientificCampaignStageOnly');
  assert.deepEqual(role.document,worker.documentByLogicalId[id],'worker scope changed');
  inlinePolicies.push(role);
 }
 const parentDocument=policyDocument(control.Resources?.ScientificV2RoleDefaultPolicy9858D04E?.Properties?.PolicyDocument);
 const parentInvoke=parentDocument.Statement.filter((statement:any)=>
  [statement?.Resource].flat().some((r:unknown)=>typeof r==='string'&&/scientific-dispatcher|adaptive-launch|adaptive-completion/.test(r)));
 assert.equal(parentInvoke.length,1,'pilot parent invoke scope missing');
 assert.deepEqual(parentInvoke[0],{Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:[dispatcher.FunctionArn],
  Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},'pilot parent may invoke only the pinned dispatcher in the scoped statement');
 const parent=packet.deployment.workflows.find(w=>String(w.stateMachineArn).endsWith(':stateMachine:adaptive-rho-dev-scientific-v2'));
 const parentRole=String(parent?.roleArn);
 assert.match(parentRole,new RegExp('^arn:aws:iam::'+p.account+':role/[A-Za-z0-9+=,.@_/-]+$'));
 const parentPolicyName=control.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyName;
 assert.match(parentPolicyName,/^[A-Za-z0-9+=,.@_-]+$/);
 const parentPolicy={roleName:parentRole.split('/').at(-1)!,policyName:parentPolicyName,document:parentDocument};
 inlinePolicies.push(parentPolicy);

 const managedPolicies=['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'].map((id,index)=>{
  const resource=resources[id];
  const name='adaptive-rho-dev-scientific-controller-'+['a','b'][index];
  assert.equal(resource?.Type,'AWS::IAM::ManagedPolicy');
  assert.equal(resource.Properties.ManagedPolicyName,name);
  assert.equal(resource.Properties.Path??'/','/');
  return {arn:`arn:aws:iam::${p.account}:policy/${name}`,document:expected.controllerParts[index]};
 });
 return {profile,binding,inlinePolicies,managedPolicies,parentPolicy};
}

/** Read-only AWS preflight for a commissioned pilot. The reviewed packet and
 * independent financial gate remain mandatory; these reads do not fund/start. */
export async function inspectPilotLiveBindingsV2(
 packet:Packet,execution:any,control:any,read:OperatorReadV2,
){
 const p=packet.launch;
 const pins=assertPilotReadinessPinsV2(packet.deployment.pilotReadiness,p.account);
 const key=scientificUpstreamRegistryKeyV2(p.campaignId);
 const route=await read(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify({pk:{S:key.pk},sk:{S:key.sk}}),'--consistent-read']);
 const bound=assertPilotRoutingAndPoliciesV2(packet,execution,route.Item,control);
 const stack=await read(['cloudformation','list-stack-resources','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane','--no-paginate']);
 assert(!stack.NextToken&&Array.isArray(stack.StackResourceSummaries),'partial ControlPlane inventory');
 const inventory=Object.fromEntries(stack.StackResourceSummaries.map((entry:any)=>
  [entry.LogicalResourceId,{type:entry.ResourceType,physicalId:entry.PhysicalResourceId}]));
 assert.equal(Object.keys(inventory).length,stack.StackResourceSummaries.length,'duplicate ControlPlane inventory entries');
 assert.deepEqual(Object.keys(inventory).sort(),Object.keys(control.Resources).sort(),'ControlPlane inventory drift');
 const gateArn='arn:aws:lambda:us-east-1:'+p.account+':function:adaptive-rho-dev-scientific-v2-gate';
 bound.parentPolicy.document=resolveScientificPilotParentPolicyV2(control,p.account,gateArn,inventory);
 for(const policy of bound.inlinePolicies){
  const live=await read(['iam','get-role-policy','--role-name',policy.roleName,'--policy-name',policy.policyName]);
  assert.equal(live.RoleName,policy.roleName);assert.equal(live.PolicyName,policy.policyName);
  assert.deepEqual(policyDocument(live.PolicyDocument),policy.document,'live inline role policy drift');
 }
 for(const policy of bound.managedPolicies){
  const live=(await read(['iam','get-policy','--policy-arn',policy.arn])).Policy;
  assert.equal(live?.Arn,policy.arn);assert.match(live.DefaultVersionId,/^v[1-9][0-9]*$/);
  const version=(await read(['iam','get-policy-version','--policy-arn',policy.arn,'--version-id',live.DefaultVersionId])).PolicyVersion;
  assert.equal(version?.VersionId,live.DefaultVersionId);assert.equal(version.IsDefaultVersion,true);
  assert.deepEqual(policyDocument(version.Document),policy.document,'live managed role policy drift');
 }
 const controllerRole='adaptive-rho-dev-scientific-controller';
 const documents=new Map<string,any[]>([[controllerRole,bound.managedPolicies.map(policy=>policy.document)]]);
 for(const policy of bound.inlinePolicies)documents.set(policy.roleName,[policy.document]);
 for(const role of documents.keys()){
  const metadata=(await read(['iam','get-role','--role-name',role])).Role;
  assert.equal(metadata?.RoleName,role);
  assert.equal(metadata.PermissionsBoundary,undefined,'unexpected pilot role permission boundary');
  const attachments=await read(['iam','list-attached-role-policies','--role-name',role]);
  assert(!attachments.IsTruncated&&!attachments.NextToken);
  const expected=role===controllerRole?bound.managedPolicies.map(i=>i.arn).sort():[];
  assert.deepEqual(attachments.AttachedPolicies.map((i:any)=>i.PolicyArn).sort(),expected,'live pilot policy attachments drift');
  const inlines=await read(['iam','list-role-policies','--role-name',role]);
  assert(!inlines.IsTruncated&&!inlines.NextToken);
  assert.deepEqual([...inlines.PolicyNames].sort(),bound.inlinePolicies.filter(i=>i.roleName===role).map(i=>i.policyName).sort(),
   'live pilot inline policy set drift');
 }
 let simulations=0;
 const simulate=async(role:string,action:string,resource:string,context:object[],allow:boolean)=>{
  const policies=documents.get(role);assert(policies?.length);
  const sim=await read(['iam','simulate-custom-policy','--policy-input-list',...policies.map(document=>JSON.stringify(document)),
   '--action-names',action,'--resource-arns',resource,'--context-entries',JSON.stringify(context)]);
  assert.equal(sim.EvaluationResults?.length,1);
  const result=sim.EvaluationResults[0];
  assert.equal(result.EvalActionName,action);assert.equal(result.EvalResourceName,resource);
  const passed=allow?result.EvalDecision==='allowed'&&!result.MissingContextValues?.length
   :['implicitDeny','explicitDeny'].includes(result.EvalDecision);
  assert(passed,'unexpected pilot policy decision for '+role+' '+action);
  simulations++;
 };
 const targets=await read(['events','list-targets-by-rule','--rule',watchdogRule]);
 assert(!targets.NextToken);
 assert.deepEqual(targets.Targets,[{Arn:pins.watchdogArn,Id:'Target0',
  Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}],'scheduled watchdog changed');
 const rule=await read(['events','describe-rule','--name',watchdogRule]);
 const ruleArn='arn:aws:events:us-east-1:'+p.account+':rule/'+watchdogRule;
 assert.equal(rule.Arn,ruleArn);assert.equal(rule.Name,watchdogRule);
 assert.equal(rule.State,'ENABLED');assert.equal(rule.ScheduleExpression,'rate(1 minute)');
 const qualifiedPermission=await read(['lambda','get-policy','--function-name',pins.watchdogArn]);
 const permissionDoc=policyDocument(qualifiedPermission.Policy);
 assert.equal(permissionDoc.Version,'2012-10-17');
 assert.equal(permissionDoc.Statement?.length,1,'unexpected qualified watchdog invocation policies');
 const {Sid,...statement}=permissionDoc.Statement[0];
 assert.equal(typeof Sid,'string');
 assert.deepEqual(statement,{Effect:'Allow',Principal:{Service:'events.amazonaws.com'},
  Action:'lambda:InvokeFunction',Resource:pins.watchdogArn,
  Condition:{StringEquals:{'AWS:SourceAccount':p.account},ArnLike:{'AWS:SourceArn':ruleArn}}},'watchdog invocation permission drift');
 const asyncConfig=await read(['lambda','get-function-event-invoke-config',
  '--function-name','adaptive-rho-dev-adaptive-watchdog','--qualifier',pins.watchdogArn.split(':').at(-1)!]);
 assert.equal(asyncConfig.FunctionArn,pins.watchdogArn);
 assert.equal(asyncConfig.MaximumRetryAttempts,0,'watchdog async retries forbidden');
 assert.equal(asyncConfig.MaximumEventAgeInSeconds,60);
 assert(!asyncConfig.DestinationConfig||Object.values(asyncConfig.DestinationConfig)
  .every(value=>value&&typeof value==='object'&&Object.keys(value).length===0),'unexpected watchdog async destination');
 const watchdog=await read(['lambda','get-function','--function-name',pins.watchdogArn,'--query','{Configuration:Configuration,Image:Code.ResolvedImageUri,Concurrency:Concurrency}']);
 assert.equal(watchdog.Configuration?.FunctionArn,pins.watchdogArn);
 assert.equal(watchdog.Configuration.Version,pins.watchdogArn.split(':').at(-1));
 assert.equal(watchdog.Configuration.State,'Active');assert.equal(watchdog.Configuration.LastUpdateStatus,'Successful');
 assert.equal(watchdog.Configuration.MemorySize,512);assert.equal(watchdog.Configuration.Timeout,55);
 assert.notEqual(watchdog.Concurrency?.ReservedConcurrentExecutions,0);
 assert.equal(watchdog.Image,`${p.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${pins.watchdogImageDigest}`);
 const validator=await read(['lambda','get-function','--function-name',bound.profile.validator.functionArn,'--query','{Configuration:Configuration,Image:Code.ResolvedImageUri}']);
 assert.equal(validator.Configuration?.FunctionArn,bound.profile.validator.functionArn);
 assert.equal(validator.Image,`${p.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${bound.profile.validator.codeHash}`,'live validator OCI image drift');

 for(const [roleName,actionArn] of [
  ['adaptive-rho-dev-scientific-dispatcher',bound.binding.launch.workflowArn],
  ['adaptive-rho-dev-scientific-dispatcher',bound.binding.launch.observerPlan.workflowVersionArn],
  ['adaptive-rho-dev-scientific-observer',bound.profile.completion.companionVersionArn],
 ]){
  const version=actionArn.split(':').at(-1)!;
  const base=actionArn.slice(0,actionArn.lastIndexOf(':'));
  for(const qualifier of [version,'unreviewed-alias','']){
   const context=qualifier?[region,{ContextKeyName:'states:StateMachineQualifier',ContextKeyValues:[qualifier],ContextKeyType:'stringList'}]:[region];
   await simulate(roleName,'states:StartExecution',base,context,qualifier===version);
  }
 }
 const partition=(prefix:string)=>prefix+'#'+p.campaignId;
 const campaign=partition('SCIENTIFIC_CAMPAIGN'),launchGrant=partition('SCIENTIFIC_LAUNCH_GRANT'),
  validatorGrant=partition('SCIENTIFIC_VALIDATOR_GRANT'),observerGrant=partition('SCIENTIFIC_OBSERVER_GRANT'),
  admission=partition('ADMISSION');
 const dispatcher='adaptive-rho-dev-scientific-dispatcher',observer='adaptive-rho-dev-scientific-observer',
  finalizer='adaptive-rho-dev-scientific-finalizer',companion=finalizer+'-companion';
 const tableArn=`arn:aws:dynamodb:us-east-1:${p.account}:table/${table}`;
 // TransactWriteItems authorizes each item with its own action and partition
 // key. Use the enclosing operation, but never aggregate keys across items.
 for(const [role,operation,key,allowed] of [
  [dispatcher,'PutItem',campaign,true],[dispatcher,'ConditionCheckItem',launchGrant,true],
  [dispatcher,'ConditionCheckItem',observerGrant,true],[dispatcher,'ConditionCheckItem',validatorGrant,true],
  [dispatcher,'PutItem',launchGrant,false],[observer,'PutItem',campaign,true],
  [companion,'ConditionCheckItem',validatorGrant,true],[companion,'PutItem',campaign,true],
  [controllerRole,'PutItem',campaign,true],[controllerRole,'ConditionCheckItem',admission,true],
  [controllerRole,'UpdateItem','EXECUTION_GLOBAL',true],[controllerRole,'PutItem',launchGrant,false],
  [finalizer,'UpdateItem',campaign,true],[finalizer,'ConditionCheckItem',validatorGrant,true],
  [finalizer,'ConditionCheckItem',admission,true],[finalizer,'PutItem',campaign,true],
  [finalizer,'UpdateItem',validatorGrant,false],
  [finalizer,'ConditionCheckItem',partition('SCIENTIFIC_WORKER_CLAIM')+'#execution',true],
  ['adaptive-rho-dev-scientific-execution-v2','PutItem',partition('SCIENTIFIC_WORKER_CLAIM')+'#execution',true],
  ['adaptive-rho-dev-scientific-execution-v2','PutItem',campaign,false],
 ] as const){
  await simulate(role,'dynamodb:'+operation,tableArn,[
   region,{ContextKeyName:'dynamodb:EnclosingOperation',ContextKeyValues:['TransactWriteItems'],ContextKeyType:'string'},
   {ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:[key],ContextKeyType:'stringList'},
  ],allowed);
 }
 return {readOnly:true,routeDigest:route.Item.digest.S,watchdogVersion:watchdog.Configuration.Version,
  runtimePoliciesVerified:bound.inlinePolicies.length+bound.managedPolicies.length,simulations,launchAuthorized:false};
}
