import {readFileSync} from 'node:fs';
import {freezePilotReductionCostV2,type PilotCommissioningCostInputV2} from '../lib/pilot-commissioning-cost-v2.js';
import {scientificPilotParentDefinitionV2,projectScientificPilotLaunchV2,projectScientificPilotObserverV2}
 from '../lib/scientific-pilot-window-projection-v2.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import test from 'node:test';import assert from 'node:assert/strict';
import {buildPilotOperatorPacketV1,buildPilotOperatorPacketV2,reviewPilotOperatorPacketV2} from '../lib/pilot-operator-packet.js';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';

const estimate={schemaVersion:'pilot-cost-estimate.1',pilotReserveMicroUsd:465090,maximumMicroUsd:1000000,existingEcrMonthlyMicroUsd:1352395,
 arithmeticFits:true,invoiceCeilingGuaranteed:false,launchAuthorized:false,unresolved:['fresh account/dev budget and monthly-ledger reservation preflight is not a funding PASS']};
function fixture(){const now=1789430400,f=launchFixtureV2(),account=f.plan.account,campaignId='v2-pilot-fixture';
 const python='sha256:'+'b'.repeat(64),execution='sha256:'+'c'.repeat(64),launch=structuredClone(f.plan);launch.campaignId=campaignId;
 launch.configurationHash='sha256:'+'a'.repeat(64);for(const s of scientificStagesV2){launch.stages[s].imageDigest=s==='execution'?execution:python;launch.stages[s].workerSeconds=120;
  launch.stages[s].settings=launch.stages[s].settings.map(ref=>({...ref,key:`jobs/v2/${s}/${campaignId}/${launch.configurationHash.slice(7)}/settings/${ref.sha256.slice(7)}`}));}
 const bytes=Buffer.from(JSON.stringify(launch)),sha256=contentHash(bytes),deadline=now+72000;
 const rates={id:'pilot-rate',validUntilEpochSeconds:deadline+3600,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2};
 const observerPlan={...f.grant.observerPlan,rateId:rates.id,rateValidUntil:rates.validUntilEpochSeconds};
 const grant={...f.grant,campaignId,configurationHash:launch.configurationHash,deadline,rateExpiry:rates.validUntilEpochSeconds,rateId:rates.id,observerPlan,
  plan:{key:`scientific-v2/launch-plans/${campaignId}/${sha256.slice(7)}.json`,version:'version-1',sha256,bytes:bytes.length}};
 const envelope:any={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,overheadMicroUsd:900000,maximumMicroUsd:1000000,
  stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:s==='execution'?execution:python,taskDeadlineSeconds:120}]))};
 const validator={functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator:1`,codeHash:'sha256:'+'d'.repeat(64),scopeHash:'sha256:'+'e'.repeat(64),memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:rates.id,rateValidUntil:rates.validUntilEpochSeconds,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:850000,finalizer:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:1`,memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,workerWindowSeconds:210,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}};
 const budget:any={envelope,rates,validator,launch:grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000};
 const deployment:any={schema:'14B.operator-deployment.1',functions:Array.from({length:5},(_,n)=>({FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:f${n}:1`})),templates:{ExecutionPlane:'sha256:'+'1'.repeat(64),ControlPlane:'sha256:'+'2'.repeat(64)},workflows:Array.from({length:4},(_,n)=>({stateMachineArn:`arn:aws:states:us-east-1:${account}:stateMachine:w${n}:1`}))};
 return {account,launch,budget,deployment,pilotCostEstimate:estimate,executionName:'pilot-fixture-1',now};}
test('materializes a hash-bound packet but no financial or launch authority',()=>{const p=buildPilotOperatorPacketV1(fixture());assert.match(p.planHash,/^sha256:/);assert.equal(p.cost.schema,'pilot-run-cost.1');assert.equal(p.financialPass,false);assert.equal(p.launchAuthorized,false);});
test('rejects plan, image and deployment drift',()=>{const plan=fixture();plan.budget.launch.plan.sha256='sha256:'+'f'.repeat(64);assert.throws(()=>buildPilotOperatorPacketV1(plan));const image=fixture();image.budget.envelope.stages.training.imageDigest='sha256:'+'f'.repeat(64);assert.throws(()=>buildPilotOperatorPacketV1(image));const deployment=fixture();deployment.deployment.templates.ExecutionPlane='bad';assert.throws(()=>buildPilotOperatorPacketV1(deployment));});

function commissioned(){
 const f=fixture(),g=f.budget.launch,account=f.account;
 const build=JSON.parse(readFileSync('../configs/pilot/cost-envelope-draft-v1.json','utf8'));
 const {lambdaBillableSeconds:_t,lambdaMemoryMiB:_m,...base}=build.quantities;
 const timing={campaign:g.campaignId,configurationHash:g.configurationHash,unitsPerShard:44,unitSeconds:120,workerSeconds:6000,
  workerPreparationAndPublicationSeconds:720,executionCollectionWaitSeconds:140,executionLaunchWorkflowSeconds:6600,
  executionWaitSeconds:110,executionObserverSeconds:6800,executionParentSeconds:7000,parentSeconds:11800};
 const digest=(s:string)=>contentHash(Buffer.from(s));
 const input:PilotCommissioningCostInputV2={timing,timingBindingVersion:'14B.pilot-timing.3',shortWorkerSeconds:420,
  maximumMicroUsd:1000000,quantities:{...base,dynamoReadUnits:246400,ecrIncrementalStorageBytesMonth:100000000,
   lambdaBilledGiBMilliseconds:20_000_000},rates:{...build.rates,lambdaMicroUsdPerGiBSecond:20},
   rateId:g.rateId,rateEvidenceSha256:digest('rates'),serviceEvidenceSha256:digest('services')};
 const profileHash=digest('profile'),frozenQuote=freezePilotReductionCostV2(input,profileHash);
 f.launch.pilotTiming={version:'14B.pilot-timing.3',timing};
 f.budget.envelope.pilotTiming=structuredClone(f.launch.pilotTiming);
 for (const s of scientificStagesV2){
   f.launch.stages[s].workerSeconds=s==='execution'?6000:420;
   f.budget.envelope.stages[s].taskDeadlineSeconds=f.launch.stages[s].workerSeconds;
 }
 f.budget.envelope.overheadMicroUsd=625240;
 f.budget.validator.otherOverheadMicroUsd=580000;
 f.budget.validator.finalizer.workerWindowSeconds=510;
 f.budget.observerAvailableMicroUsd=180000;
 f.budget.remainingServicesMicroUsd=400000;
 const planBytes=Buffer.from(JSON.stringify(f.launch)),planHash=contentHash(planBytes);
 g.plan={...g.plan,key:'scientific-v2/launch-plans/'+g.campaignId+'/'+planHash.slice(7)+'.json',
  sha256:planHash,bytes:planBytes.byteLength};
 const lambda='arn:aws:lambda:us-east-1:'+account+':function:',state='arn:aws:states:us-east-1:'+account+':stateMachine:';
 const dispatcherArn=lambda+'adaptive-rho-dev-scientific-dispatcher:3';
 const companionArn=state+'adaptive-rho-dev-scientific-finalizer-companion:5';
 const validator=f.budget.validator;
 validator.finalizer.functionArn=lambda+'adaptive-rho-dev-scientific-finalizer:2';
 f.deployment.functions=[
  [dispatcherArn,256,30],[g.controllerArn,2048,30],[g.observerPlan.functionArn,256,30],
  [validator.functionArn,2048,60],[validator.finalizer.functionArn,512,120],
 ].map(([arn,MemorySize,Timeout])=>({FunctionArn:arn,Version:String(arn).split(':').at(-1),MemorySize,Timeout}));
 f.deployment.workflows=[
  [state+'adaptive-rho-dev-scientific-v2',scientificPilotParentDefinitionV2(dispatcherArn,lambda+'adaptive-rho-dev-scientific-v2-gate',timing)],
  [g.workflowArn,projectScientificPilotLaunchV2(g.controllerArn,account,timing)],
  [g.observerPlan.workflowVersionArn,projectScientificPilotObserverV2(g.observerPlan.functionArn,account,timing)],
  [companionArn,finalizerCompanionDefinitionV2({campaignId:g.campaignId,configurationHash:g.configurationHash,functionArn:validator.finalizer.functionArn})],
 ].map(([stateMachineArn,definition])=>({stateMachineArn,definition:JSON.stringify(definition),type:'STANDARD',loggingConfiguration:{level:'OFF'}}));
 const gateCodeSha256=digest('reviewed gate ZIP');
 f.deployment.functions.push({FunctionArn:lambda+'adaptive-rho-dev-scientific-v2-gate',Version:'$LATEST',
  MemorySize:256,Timeout:25,CodeSha256:Buffer.from(gateCodeSha256.slice(7),'hex').toString('base64')});
 return {...f,dispatcherArn,companionArn,gateCodeSha256,commissioning:{input,frozenQuote,profileHash}};
}

test('commissioned operator packet reserves the full pilot and binds four exact workflows',()=>{
 const input=commissioned(),packet=buildPilotOperatorPacketV2(input);
 assert.equal(packet.schema,'14B.operator-packet.2');
 assert.equal(packet.cost.durableReservationMicroUsd,1000000);
 assert.equal(packet.launch.pilotTiming?.version,'14B.pilot-timing.3');
 assert.equal(packet.financialPass,false);
 assert.equal(packet.launchAuthorized,false);
 assert.throws(()=>buildPilotOperatorPacketV1(input),/commissioned packet/);
});


test('only the reviewed parent may log errors with execution data excluded',()=>{
 const f=commissioned();
 const secure={level:'ERROR',includeExecutionData:false,destinations:[
  {cloudWatchLogsLogGroup:{logGroupArn:'arn:aws:logs:us-east-1:'+f.account+':log-group:/adaptive-rho/dev/scientific-v2-workflow:*'}}
 ]};
 Object.assign(f.deployment.workflows[0].loggingConfiguration,secure);
 buildPilotOperatorPacketV2(f);
 const unsafe=structuredClone(f);
 Object.assign(unsafe.deployment.workflows[0].loggingConfiguration,{includeExecutionData:true});
 assert.throws(()=>buildPilotOperatorPacketV2(unsafe),/callback tokens/);
 const wrong=structuredClone(f);
 Object.assign(wrong.deployment.workflows[0].loggingConfiguration,{destinations:[]});
 assert.throws(()=>buildPilotOperatorPacketV2(wrong),/callback tokens/);
 const observer=structuredClone(f);
 Object.assign(observer.deployment.workflows[2].loggingConfiguration,secure);
 assert.throws(()=>buildPilotOperatorPacketV2(observer),/callback tokens/);
});

test('commissioned packet rejects old cadence, mismatched scope, and changes to priced functions',()=>{
 for(const change of [
  (f:ReturnType<typeof commissioned>)=>{
   const definition=JSON.parse(f.deployment.workflows[1].definition);definition.States.Wait.Seconds=10;
   f.deployment.workflows[1].definition=JSON.stringify(definition);
  },
  (f:ReturnType<typeof commissioned>)=>{f.deployment.functions[1].MemorySize=1024;},
  (f:ReturnType<typeof commissioned>)=>{f.deployment.functions.pop();},
  (f:ReturnType<typeof commissioned>)=>{f.deployment.workflows[0].loggingConfiguration.level='ALL';},
  (f:ReturnType<typeof commissioned>)=>{f.budget.envelope.pilotTiming.version='14B.pilot-timing.2';},
  (f:ReturnType<typeof commissioned>)=>{f.commissioning.frozenQuote={...f.commissioning.frozenQuote,pilot_reservation_micro_usd:1};},
 ]){
  const f=commissioned();change(f);assert.throws(()=>buildPilotOperatorPacketV2(f));
 }
});

test('independent dry-run packet review reproduces cost and exact bindings without allowing mutations',()=>{
 const input=commissioned(),packet=buildPilotOperatorPacketV2(input);
 assert.equal(reviewPilotOperatorPacketV2(packet,input.account,input.now).planHash,packet.planHash);
 for(const change of [
  (p:typeof packet)=>({...p,financialPass:true as const}),
  (p:typeof packet)=>({...p,cost:{...p.cost,durableReservationMicroUsd:1}}),
  (p:typeof packet)=>({...p,deployment:{...p.deployment,functions:[...p.deployment.functions,p.deployment.functions[0]]}}),
 ]){
  const changed=change(packet);
  assert.throws(()=>reviewPilotOperatorPacketV2(changed as typeof packet,input.account,input.now));
 }
});


test('pilot task preflight shares the production launcher constraints',async()=>{
 const {assertPilotTaskDefinitionV2}=await import('../lib/scientific-pilot-live-qualification-v2.js');
 const value=commissioned(),p=buildPilotOperatorPacketV2(value),account=p.launch.account,stage='execution';
 const task=p.launch.stages[stage],family='adaptive-rho-dev-scientific-'+stage;
 const role=(stage:string)=>`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${stage}-v2`;
 const definition={taskDefinitionArn:task.taskDefinition,family,revision:1,status:'ACTIVE',cpu:'1024',memory:'2048',
  networkMode:'awsvpc',requiresCompatibilities:['FARGATE'],runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
  taskRoleArn:role(stage),executionRoleArn:role('image-pull'),volumes:[{name:'scientific-scratch'}],
  containerDefinitions:[{name:'worker',essential:true,readonlyRootFilesystem:true,user:'65532:65532',
   image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${task.imageDigest}`,
   command:['--pilot-execution-v1'],stopTimeout:30,linuxParameters:{initProcessEnabled:true,capabilities:{drop:['ALL']}},
   logConfiguration:{logDriver:'awslogs',options:{'awslogs-group':'/adaptive-rho/dev/scientific-v2/'+stage,
    'awslogs-region':'us-east-1','awslogs-stream-prefix':'worker',mode:'non-blocking','max-buffer-size':'1m'}},
   mountPoints:[{sourceVolume:'scientific-scratch',containerPath:'/tmp',readOnly:false}]}]};
 assert.doesNotThrow(()=>assertPilotTaskDefinitionV2(p,stage,definition));
 for(const change of [
  (d:typeof definition)=>{d.revision=2;},
  (d:typeof definition)=>{d.taskRoleArn=role('generation');},
  (d:typeof definition)=>{d.containerDefinitions[0].command=['--scientific-execution-v2'];},
  (d:typeof definition)=>{d.containerDefinitions[0].mountPoints[0].readOnly=true;},
 ]) {
  const drift=structuredClone(definition);change(drift);
  assert.throws(()=>assertPilotTaskDefinitionV2(p,stage,drift),/task definition|volume/);
 }
});

test('pilot runtime qualification enforces exact sealed route, policies and watcher',async()=>{
 const {assertPilotRoutingAndPoliciesV2,assertPilotReadinessPinsV2,inspectPilotLiveBindingsV2}=await import('../lib/scientific-pilot-live-qualification-v2.js');
 const {scientificUpstreamRegistryItemV2}=await import('../lib/scientific-upstream-registry-v2.js');
 const {scientificUpstreamPoliciesV2}=await import('../lib/scientific-upstream-policies-v2.js');
 const {scientificWorkerIamV2}=await import('../lib/scientific-worker-iam-v2.js');
 const {finalizerIamV2}=await import('../lib/scientific-finalizer-iam-v2.js');
 const {scientificCompanionRolePolicyV2}=await import('../lib/scientific-companion-resources-v2.js');
 const {resolveScientificPilotParentPolicyV2}=await import('../lib/scientific-pilot-window-projection-v2.js');
 const f=commissioned(),p=f.launch,b=f.budget,g=b.launch,account=p.account;
 const digest=(o:unknown)=>contentHash(Buffer.from(JSON.stringify(o)));
 const prefix='adaptive-rho-dev-scientific-';
 const validator={functionArn:b.validator.functionArn,codeHash:b.validator.codeHash};
 const completion={finalizerArn:b.validator.finalizer.functionArn,companionVersionArn:f.companionArn};
 const profile={schemaVersion:'14B.scientific-upstream-profile.2' as const,account,campaignId:p.campaignId,configurationHash:p.configurationHash,
  scopeHash:b.validator.scopeHash,validator,completion,plan:g.plan,pilotTiming:p.pilotTiming!};
 const binding={schemaVersion:'14B.scientific-upstream-binding.1' as const,profileHash:digest(profile),launch:g,
  dispatcher:{dispatcherArn:f.dispatcherArn,observer:{account,campaignId:p.campaignId,configurationHash:p.configurationHash,
   pin:validator,scopeHash:profile.scopeHash,observerPlan:g.observerPlan,availableMicroUsd:b.observerAvailableMicroUsd,completion}}};
 const encode=(row:Record<string,string>)=>Object.fromEntries(Object.entries(row).map(([k,S])=>[k,{S}]));
 const route=encode(scientificUpstreamRegistryItemV2(profile,binding));
 const docs=scientificUpstreamPoliciesV2(profile,binding,p);
 const role=(name:string,policyName:string,document:any,trust?:unknown)=>({Type:'AWS::IAM::Role',
  Properties:{RoleName:prefix+name,AssumeRolePolicyDocument:trust,Policies:[{PolicyName:policyName,PolicyDocument:document}]}});
 const managed=(name:string,document:any)=>({Type:'AWS::IAM::ManagedPolicy',Properties:{ManagedPolicyName:prefix+'controller-'+name,PolicyDocument:document}});
 const vars={SCIENTIFIC_UPSTREAM_PROFILE:JSON.stringify(profile),SCIENTIFIC_UPSTREAM_PROFILE_HASH:digest(profile)};
 const validatorVars={VALIDATOR_SCOPE_HASH:profile.scopeHash,VALIDATOR_CODE_HASH:validator.codeHash};
 const finalizerVars={SCIENTIFIC_FINALIZER_PINS:JSON.stringify({campaignId:p.campaignId,configurationHash:p.configurationHash,
  scopeHash:profile.scopeHash,pin:validator})};
 const functionResource=(Variables:unknown)=>({Type:'AWS::Lambda::Function',Properties:{Environment:{Variables}}});
 for(const receipt of f.deployment.functions){
  if([g.controllerArn,g.observerPlan.functionArn,f.dispatcherArn].includes(receipt.FunctionArn)){
   receipt.Environment={Variables:vars};receipt.CodeSha256=Buffer.alloc(32,1).toString('base64');
  }
  if(receipt.FunctionArn===validator.functionArn)receipt.Environment={Variables:validatorVars};
  if(receipt.FunctionArn===completion.finalizerArn)receipt.Environment={Variables:finalizerVars};
 }
 const companionDoc=scientificCompanionRolePolicyV2(account,{campaignId:p.campaignId,configurationHash:p.configurationHash,functionArn:completion.finalizerArn});
 const execution:any={Resources:{
  ScientificV2DispatcherFunction:functionResource(vars),ScientificV2ObserverFunction:functionResource(vars),ScientificV2ControllerFunction:functionResource(vars),
  ScientificV2ValidatorFunction:functionResource(validatorVars),ScientificV2FinalizerFunction:functionResource(finalizerVars),
  ScientificV2DispatcherRole:role('dispatcher','ScopedScientificObservation',docs.dispatcher),
  ScientificV2ObserverRole:role('observer','ScopedScientificObservation',docs.observer),
  ScientificV2ObserverWorkflowRole:role('observer-workflow','InvokePinnedObserver',docs.observerWorkflow),
  ScientificV2LaunchWorkflowRole:role('launch-workflow','BoundedScientificLaunch',docs.launchWorkflow),
  ScientificV2FinalizerRole:role('finalizer','ScientificFinalizationOnly',finalizerIamV2(account,p.campaignId,p.configurationHash,validator.functionArn)),
  ScientificV2FinalizerCompanionRole:role('finalizer-companion',companionDoc.PolicyName,companionDoc.PolicyDocument),
  ScientificV2ControllerPolicyA:managed('a',docs.controllerParts[0]),ScientificV2ControllerPolicyB:managed('b',docs.controllerParts[1]),
 }};
 for(const stage of scientificStagesV2){
  const w=scientificWorkerIamV2(account,p.campaignId,p.configurationHash,stage);
  if(stage==='execution')w.PolicyDocument.Statement.push({Sid:'ScientificCampaignPointsOnly',
   Condition:{'ForAllValues:StringLike':{'dynamodb:LeadingKeys':[
    p.campaignId+'|*|dp-shared-14A.1|'+'a'.repeat(40)+'|'+'b'.repeat(64),
   ]}}} as any);
  execution.Resources['ScientificV2'+stage[0].toUpperCase()+stage.slice(1)+'Role']=role(stage+'-v2','ScientificCampaignStageOnly',w.PolicyDocument,w.AssumeRolePolicyDocument);
 }
 f.deployment.workflows[0].roleArn=`arn:aws:iam::${account}:role/pilot-parent-fixture`;
 const control:any={Resources:{ScientificV2RoleDefaultPolicy9858D04E:{Type:'AWS::IAM::Policy',Properties:{PolicyName:'PilotParentFixture',
  PolicyDocument:{...docs.parentDispatcherInvoke,Statement:[{...docs.parentDispatcherInvoke.Statement[0],Resource:[f.dispatcherArn]}]}}}}};
 const gateId='ScientificV2GateBCAB9F22',gateName='adaptive-rho-dev-scientific-v2-gate',gateArn='arn:aws:lambda:us-east-1:'+account+':function:'+gateName;
 const controlInventory:Record<string,{type:string;physicalId:string}>={
  [gateId]:{type:'AWS::Lambda::Function',physicalId:gateName},
  ScientificV2RoleDefaultPolicy9858D04E:{type:'AWS::IAM::Policy',physicalId:'PilotParentFixture'}
 };
 control.Resources[gateId]={Type:'AWS::Lambda::Function',Properties:{FunctionName:gateName}};
 const parentStatements=control.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement;
 parentStatements.unshift({Effect:'Allow',Action:'lambda:InvokeFunction',Resource:{'Fn::GetAtt':[gateId,'Arn']}});
 for(const stage of scientificStagesV2){
  const id='PilotQueue'+stage,name='adaptive-rho-dev-scientific-v2-'+stage;
  control.Resources[id]={Type:'AWS::SQS::Queue',Properties:{QueueName:name}};
  controlInventory[id]={type:'AWS::SQS::Queue',physicalId:'https://sqs.us-east-1.amazonaws.com/'+account+'/'+name};
  parentStatements.push({Effect:'Allow',Action:'sqs:SendMessage',Resource:{'Fn::GetAtt':[id,'Arn']}});
 }
 const parentPolicy=resolveScientificPilotParentPolicyV2(control,account,gateArn,controlInventory);
 f.deployment.templates={ExecutionPlane:digest(execution),ControlPlane:digest(control)};
 const watchdogArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-watchdog:45`;
 const watchdogImageDigest=digest('watchdog');
 const pilotReadiness={watchdogArn,watchdogImageDigest,exposure:{
  month:'2026-12',day:'2026-12-04',taskCommittedMicroUsd:0,accountUnreportedMicroUsd:0,devExposureFloorMicroUsd:21_238_400,dailyUnreportedMicroUsd:0}};
 f.deployment.pilotReadiness=pilotReadiness;
 const packet=buildPilotOperatorPacketV2(f);
 assert.deepEqual(assertPilotReadinessPinsV2(packet.deployment.pilotReadiness,account),pilotReadiness);
 assert.throws(()=>assertPilotReadinessPinsV2({...pilotReadiness,watchdogArn:watchdogArn.replace(':45',':live')},account));
 const verified=assertPilotRoutingAndPoliciesV2(packet,execution,route,control);
 assert.equal(verified.binding.dispatcher.dispatcherArn,f.dispatcherArn);
 assert.throws(()=>assertPilotRoutingAndPoliciesV2(packet,execution,{...route,digest:{S:digest('changed')}},control),/digest/);
 const drift=structuredClone(execution);
 drift.Resources.ScientificV2ObserverRole.Properties.Policies[0].PolicyDocument.Statement.pop();
 const drifted=structuredClone(packet);
 drifted.deployment.templates.ExecutionPlane=digest(drift);
 assert.throws(()=>assertPilotRoutingAndPoliciesV2(drifted,drift,route,control),/observer runtime IAM/);

 let simulations=0,watchdogDrift=false,watchdogRetries=0,watchdogRuleArn='arn:aws:events:us-east-1:'+account+':rule/adaptive-rho-dev-execution-watchdog-tick';
 const read=async(args:string[])=>{
  const get=(key:string)=>args[args.indexOf(key)+1];
  const [service,action]=args;
  if(service==='dynamodb')return {Item:route};
  if(service==='cloudformation'&&action==='list-stack-resources'){
   assert.equal(get('--stack-name'),'AdaptiveRhoPlatform-dev-ControlPlane');
   return {StackResourceSummaries:Object.entries(controlInventory).map(([id,r])=>
    ({LogicalResourceId:id,ResourceType:r.type,PhysicalResourceId:r.physicalId}))};
  }
  if(service==='iam'&&action==='get-role-policy'){
   const row=verified.inlinePolicies.find(i=>i.roleName===get('--role-name')&&i.policyName===get('--policy-name'));assert(row);
   return {RoleName:row.roleName,PolicyName:row.policyName,
    PolicyDocument:encodeURIComponent(JSON.stringify(row.policyName==='PilotParentFixture'?parentPolicy:row.document))};
  }
  if(service==='iam'&&action==='get-policy')return {Policy:{Arn:get('--policy-arn'),DefaultVersionId:'v2'}};
  if(service==='iam'&&action==='get-policy-version')return {PolicyVersion:{VersionId:'v2',IsDefaultVersion:true,
   Document:verified.managedPolicies.find(i=>i.arn===get('--policy-arn'))!.document}};
  if(service==='iam'&&action==='get-role')return {Role:{RoleName:get('--role-name')}};
  if(service==='iam'&&action==='list-attached-role-policies')return {AttachedPolicies:get('--role-name').endsWith('-controller')
   ?verified.managedPolicies.map(i=>({PolicyArn:i.arn})):[]};
  if(service==='iam'&&action==='list-role-policies')return {PolicyNames:verified.inlinePolicies.filter(i=>i.roleName===get('--role-name')).map(i=>i.policyName)};
  if(service==='events'&&action==='list-targets-by-rule')return {Targets:[{Arn:watchdogDrift?watchdogArn.replace(':45',':44'):watchdogArn,
   Id:'Target0',Input:'{"schemaVersion":"14B.adaptive-watchdog-request.1"}',RetryPolicy:{MaximumRetryAttempts:0}}]};
  if(service==='events'&&action==='describe-rule')return {Name:'adaptive-rho-dev-execution-watchdog-tick',Arn:watchdogRuleArn,
   State:'ENABLED',ScheduleExpression:'rate(1 minute)'};
  if(service==='lambda'&&action==='get-function-event-invoke-config')return {FunctionArn:watchdogArn,MaximumRetryAttempts:watchdogRetries,
   MaximumEventAgeInSeconds:60,DestinationConfig:{OnSuccess:{},OnFailure:{}}};
  if(service==='lambda'&&action==='get-policy')return {Policy:JSON.stringify({Version:'2012-10-17',Statement:[
   {Sid:'fixture',Effect:'Allow',Principal:{Service:'events.amazonaws.com'},Action:'lambda:InvokeFunction',Resource:watchdogArn,
    Condition:{StringEquals:{'AWS:SourceAccount':account},ArnLike:{'AWS:SourceArn':watchdogRuleArn}}}]})};
  if(service==='lambda'){
   const ecr=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@`;
   if(get('--function-name')===watchdogArn)return {Image:ecr+watchdogImageDigest,Configuration:{
    FunctionArn:watchdogArn,Version:'45',State:'Active',LastUpdateStatus:'Successful',MemorySize:512,Timeout:55}};
   return {Image:ecr+validator.codeHash,Configuration:{FunctionArn:validator.functionArn}};
  }
  if(service==='iam'&&action==='simulate-custom-policy'){
   simulations++;
   const context=JSON.parse(get('--context-entries')),api=get('--action-names'),resource=get('--resource-arns');
   const key=context.find((c:any)=>c.ContextKeyName==='dynamodb:LeadingKeys');
   if(key)assert.equal(key.ContextKeyValues.length,1);
   const entries=args.slice(args.indexOf('--policy-input-list')+1,args.indexOf('--action-names')).flatMap(row=>JSON.parse(row).Statement);
   const results=entries.filter((statement:any)=>[statement.Action].flat().includes(api)&&[statement.Resource].flat().includes(resource)
    &&Object.entries(statement.Condition?.['ForAllValues:StringEquals']??{}).every(([name,allowed]:[string,any])=>
      context.find((entry:any)=>entry.ContextKeyName===name)?.ContextKeyValues?.every((v:string)=>allowed.includes(v)))
    &&Object.entries(statement.Condition?.StringEquals??{}).every(([name,value])=>
      context.find((entry:any)=>entry.ContextKeyName===name)?.ContextKeyValues?.includes(value))
    &&Object.entries(statement.Condition?.['ForAnyValue:StringEquals']??{}).every(([name,allowed]:[string,any])=>
      context.find((entry:any)=>entry.ContextKeyName===name)?.ContextKeyValues?.some((v:string)=>allowed.includes(v))));
   return {EvaluationResults:[{EvalActionName:api,EvalResourceName:resource,EvalDecision:
    results.some((i:any)=>i.Effect==='Deny')?'explicitDeny':results.some((i:any)=>i.Effect==='Allow')?'allowed':'implicitDeny'}]};
  }
  throw Error('unexpected read '+args.slice(0,2).join(' '));
 };
 const ready=await inspectPilotLiveBindingsV2(packet,execution,control,read);
 assert.equal(ready.launchAuthorized,false);
 assert.equal(ready.simulations,simulations);
 assert.equal(ready.routeDigest,route.digest.S);
 watchdogDrift=true;
 await assert.rejects(inspectPilotLiveBindingsV2(packet,execution,control,read),/watchdog changed/);
 watchdogDrift=false;watchdogRetries=1;
 await assert.rejects(inspectPilotLiveBindingsV2(packet,execution,control,read),/async retries forbidden/);
});


test('exact pilot quote composes one ledger debit and disjoint grants',async()=>{
 const {composePilotFundingV2}=await import('../lib/scientific-pilot-funding-v2.js');
 const {reviewScientificBudgetCompositionV2}=await import('../lib/scientific-budget-composition-v2.js');
 const f=commissioned(),g=f.budget.launch,v=f.budget.validator;
 const input={launch:f.launch,planVersionId:'fixture-wire-exact-version',commissioning:f.commissioning,
  now:f.now,deadline:g.deadline,rateExpiry:g.rateExpiry,pins:{
   controllerArn:g.controllerArn,launchWorkflowArn:g.workflowArn,observerArn:g.observerPlan.functionArn,
   observerWorkflowArn:g.observerPlan.workflowVersionArn,validatorArn:v.functionArn,validatorImageDigest:v.codeHash,
   validatorScopeHash:v.scopeHash,finalizerArn:v.finalizer.functionArn}};
 const budget=composePilotFundingV2(input);
 const packet=buildPilotOperatorPacketV2({...f,budget});
 const review=reviewScientificBudgetCompositionV2({...budget,now:f.now});
 assert.equal(review.campaignReservedMicroUsd,packet.cost.itemizedEstimate.pilotReserveMicroUsd);
 assert.equal(review.campaignReservedMicroUsd,review.workerReservedMicroUsd+review.validatorAndFinalizerMicroUsd+
  review.observerMicroUsd+review.controllerAndLaunchMicroUsd+review.otherServicesAllowanceMicroUsd);
 assert.equal(review.remainingServicesHeadroomMicroUsd,0);
 assert.equal(review.overheadHeadroomMicroUsd,0);
 assert.throws(()=>composePilotFundingV2({...input,planVersionId:'UNPUBLISHED'}),/resolved/);
 assert.throws(()=>composePilotFundingV2({...input,commissioning:{...input.commissioning,frozenQuote:{}}}),/reducer and operator cost differ/);
});

test('pilot ledger diagnosis runs the remaining gates and cannot authorize a write',async()=>{
 const {scientificOperatorPreflightV2}=await import('../lib/scientific-operator-preflight-v2.js');
 const {inspectScientificOperatorPlanV2}=await import('../lib/scientific-operator-sequence-v2.js');
 const input=commissioned(),packet=buildPilotOperatorPacketV2(input);
 const {account,now}=input,day=new Date(now*1000).toISOString().slice(0,10);
 const exposure={month:day.slice(0,7),day,taskCommittedMicroUsd:0,accountUnreportedMicroUsd:15_000_000,
  devExposureFloorMicroUsd:21_238_400,dailyUnreportedMicroUsd:500_000};
 const money=(Amount:string)=>({Amount,Unit:'USD'});
 let healthy=true;
 const read=async(args:string[])=>{
  const [service,operation]=args;
  if(service==='sts')return {Account:account,Arn:'arn:aws:sts::'+account+':assumed-role/AdaptiveRhoPlatformDeploymentRole/test'};
  if(service==='ecs')return {taskArns:[]};
  if(service==='stepfunctions')return {executions:[]};
  if(service==='dynamodb'){
   const value=JSON.parse(args[args.indexOf('--key')+1]).pk.S;
   if(value.startsWith('MONTH#'))return {Item:{reserved_micro_usd:{N:'9395400'},cap_micro_usd:{N:'9395400'}}};
   if(value==='EXECUTION_GLOBAL')return {Item:{active:{N:'0'}}};
   if(value==='WATCHDOG')return {Item:{last_success:{N:String(healthy?now:now-181)}}};
   return {};
  }
  assert.equal(service,'budgets');assert.equal(operation,'describe-budget');
  const name=args[args.indexOf('--budget-name')+1],dev=name==='adaptive-rho-dev-monthly-5usd',daily=name==='My Budget';
  return {Budget:{BudgetName:name,BudgetType:'COST',TimeUnit:daily?'DAILY':'MONTHLY',
   BudgetLimit:money(dev?'24.19':daily?'5':'50'),LastUpdatedTime:new Date((now-60)*1000).toISOString(),
   TimePeriod:{Start:'2026-01-01',End:'2027-01-01'},
   CalculatedSpend:{ActualSpend:money('0.1'),...(!daily?{ForecastedSpend:money('1')}:{} )},
   ...(dev?{CostFilters:{TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']}}:
    {BillingViewArn:'arn:aws:billing::'+account+':billingview/primary',Metrics:['UnblendedCost'],
     ...(daily?{FilterExpression:{Not:{Dimensions:{Key:'RECORD_TYPE',Values:['Credit','Refund']}}}}:{})})}};
 };
 const check=(diagnose:boolean)=>scientificOperatorPreflightV2(read,async()=>{},async()=>{},packet.cost,
  ()=>now,()=>packet.cost,0,exposure,diagnose)(packet.plan,'register');
 await assert.rejects(check(false),/monthly admission exhausted/);
 const diagnostic=await check(true);
 assert.equal(diagnostic.launchAuthorized,false);
 assert.equal(diagnostic.readOnly,true);
 assert('requiredLedgerCapMicroUsd' in diagnostic);
 assert.equal(diagnostic.requiredLedgerCapMicroUsd,10_395_400);
 assert.equal(diagnostic.ledgerBlocking,true);
 healthy=false;
 await assert.rejects(check(true),/watchdog stale/);
 const minimum=packet.launch.pilotTiming!.timing.parentSeconds+1200;
 assert.throws(()=>inspectScientificOperatorPlanV2(packet.plan,packet.plan.budget.launch.deadline-minimum+1),/window/);
 assert.doesNotThrow(()=>inspectScientificOperatorPlanV2(packet.plan,packet.plan.budget.launch.deadline-minimum));
});

