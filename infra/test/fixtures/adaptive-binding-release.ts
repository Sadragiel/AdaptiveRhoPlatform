/** Synthetic future AWS responses only. Saved topology is normalized to account
 * zero; the capsule deliberately has NO valid financial evidence/run authority. */
import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {releaseHash,adaptiveReleaseDependencies,advanceReleaseTransaction,type ReleaseJournal,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {adaptiveHostReleaseEnvironment,adaptiveReleaseHosts} from '../../lib/adaptive-host-release-template.js';
import {adaptiveRegistryDeployment} from '../../lib/adaptive-registered-hosts.js';
import {adaptiveHostReleasePin} from '../../lib/adaptive-host-release.js';
import {adaptiveLaunchSelf} from '../../lib/adaptive-launch-capsule.js';
import {adaptiveControllerDeploymentDefinition} from '../../lib/adaptive-controller-deployment.js';
import {adoptApprovedAdaptiveTiming,approvedAdaptiveBudgetDraft,type AdaptiveTimingDecisionInputs} from '../../lib/adaptive-approved-timing.js';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {composeAdaptiveBindingRelease,createAdaptiveBindingReleasePorts,type BindingReleaseInput} from '../../scripts/support/adaptive-binding-release-ports.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall,type ReleaseInventory} from '../../scripts/support/adaptive-release-cfn-transport.js';
import {workflowSnapshot} from './scientific-upstream-release.js';

export const bindingAccount='000000000000',bindingStack='AdaptiveRhoPlatform-dev-ExecutionPlane',bindingOther='AdaptiveRhoPlatform-dev-ControlPlane';
const root=resolve(__dirname,'../../..'),account=bindingAccount,read=(folder:string,file:string)=>JSON.parse(readFileSync(resolve(root,'artifacts/step14b',folder,file+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const source='adaptive-retained-host-release-20260917',base='adaptive-baseline-20800217-3c7c-4ad1-aeb0-116186b95d64',title=(s:string)=>s[0].toUpperCase()+s.slice(1);
const inventory=(kind:string):ReleaseInventory=>Object.fromEntries(read(base,kind+'-resources').map((r:any)=>[r.LogicalResourceId,{type:r.ResourceType,physicalId:r.PhysicalResourceId}]));
export function bindingFixture(approved=true):BindingReleaseInput {
  const before=read(source,'template.redacted'),proof=read(source,'verified'),snapshots=read(source,'configured-snapshots'),profile=proof.readback.profile;
  const cfg=(name:string)=>readFileSync(resolve(root,'configs',name)),timingDecision:AdaptiveTimingDecisionInputs={decision:cfg('adaptive-technical-envelope-6x120-20260917.json'),
    prior:cfg('adaptive-technical-envelope.json'),operating:cfg('adaptive-operating-budget-review-20260917.json')};
  if(approved)profile.runtime.taskSeconds=120;
  const beforeInventory=inventory('ExecutionPlane'),hostVersionIds:Record<string,string>={},retained:Record<string,any>={};
  for(const role of adaptiveReleaseHosts){const id='Adaptive'+title(role)+'Function',p=before.Resources[id].Properties,s=snapshots[role];
    p.Environment={Variables:adaptiveHostReleaseEnvironment(role,adaptiveRegistryDeployment(profile),adaptiveHostReleasePin.platform)};s.function.Configuration.Environment=structuredClone(p.Environment);
    hostVersionIds[role]=Object.keys(beforeInventory).find(k=>beforeInventory[k].type==='AWS::Lambda::Version'&&beforeInventory[k].physicalId===s.function.Configuration.FunctionArn)!;assert(hostVersionIds[role]);}
  for(const [id,v] of Object.entries<any>(before.Resources))if(id.startsWith('Adaptive')&&v.Type==='AWS::Lambda::Version'){
    const kind=v.Properties.FunctionName.Ref.slice('Adaptive'.length,-'Function'.length).toLowerCase(),s=structuredClone(snapshots[kind].function);
    s.Configuration.FunctionArn=beforeInventory[id].physicalId;s.Configuration.Version=beforeInventory[id].physicalId.split(':').at(-1);retained[id]=s;}
  for(const kind of ['Validator','Finalizer','Controller','Observer','Dispatcher'])before.Resources['ScientificV2'+kind+'Function'].Properties.ReservedConcurrentExecutions=0;
  const scenario=adoptApprovedAdaptiveTiming(timingDecision).scenario;
  return {account,before,other:read(base,'ControlPlane-template'),beforeInventory,otherInventory:inventory('ControlPlane'),snapshots,hostVersionIds,retained,
    hostImage:adaptiveHostReleasePin.platform,recipe:{phase:'controller-binding'},...(approved?{timingDecision}:{}),
    plan:{schemaVersion:'14B.adaptive-controller-deployment.1',profile,completionFunctionArn:proof.readback.completionFunctionArn,deadline:2500,maximumTicks:8,
      costEvidenceHash:adoptApprovedAdaptiveTiming(timingDecision).evidenceHash,maximumMicroUsd:scenario.cost.maximumMicroUsd,
      scheduler:{intervalSeconds:30,taskTimeoutSeconds:125,workflowTimeoutSeconds:1335},completionTimeoutSeconds:125}};
}
export function bindingCapsule(input:BindingReleaseInput,workflow:any){
  const p=input.plan,profile=p.profile,i=input.timingDecision!,t=adoptApprovedAdaptiveTiming(i),
    financialEvidence=JSON.stringify({SYNTHETIC_NOT_FINANCIAL_PASS:true}),serviceReview=JSON.stringify({invokerArn:adaptiveLaunchSelf}),
    specification:any={campaign:profile.adaptiveCampaign,runtime:profile.runtime,controller:profile.controller,gateway:profile.gateway,
      watchdog:{functionVersion:profile.watchdog.functionVersion,existingCampaigns:[]},runtimeInventoryHash:profile.runtimeInventoryHash,validatorSourceHash:profile.validatorSourceHash,
      deadline:p.deadline,maximumTicks:8,scheduler:p.scheduler,cost:{evidenceHash:p.costEvidenceHash,...t.scenario.cost},maximumSamples:8,progressIntervalMilliseconds:20000,
      initial:{maximumStarts:6,maximumWorkers:2,workerCount:1,bounds:{MaximumWorkers:2,ReservedOverheadPolicy:{SchemaVersion:'14B.reserved-overhead-policy.1',
        FixedReservedMicroUsd:t.scenario.cost.fixedMicroUsd,MaximumMicroUsd:t.scenario.cost.maximumMicroUsd,EvidenceHash:p.costEvidenceHash}},telemetryPolicy:{MaximumAgeMilliseconds:50000}}},
    budget=approvedAdaptiveBudgetDraft(i,specification,1000,{id:'SYNTHETIC',validUntilEpochSeconds:3000,cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2}),
    envelope={schemaVersion:'14B.adaptive-launch-envelope.1',invokerArn:adaptiveLaunchSelf,profile,producerImageDigest:input.hostImage,
      configurationHash:t.decision.sourceConfigurationHash,controllerWorkflowArn:workflow.stateMachineArn,
      controllerWorkflowHash:releaseHash(adaptiveControllerDeploymentDefinition(input.controllerPlan??p).definition),
      completionFunctionArn:p.completionFunctionArn,completionTimeoutSeconds:p.completionTimeoutSeconds,specification,budget,
      financial:{evidenceHash:contentHash(Buffer.from(financialEvidence)),serviceBoundsHash:contentHash(Buffer.from(serviceReview)),parentReservedMicroUsd:832440,maximumAdditionalMicroUsd:167000}};
  const capsuleRaw=JSON.stringify({schemaVersion:'14B.adaptive-launch-capsule.2',envelope:JSON.stringify(envelope),financialEvidence,serviceReview}),sha256=contentHash(Buffer.from(capsuleRaw));
  return {capsuleRaw,reference:JSON.stringify({key:`adaptive-launch/${profile.parentCampaign}/${sha256.slice(7)}.json`,version:'LOCAL_CAPSULE_VERSION',sha256,bytes:Buffer.byteLength(capsuleRaw)})};
}
export function bindingSimulator(){
  const initial=bindingFixture(),state={template:initial.before,inventory:initial.beforeInventory,executed:false,creating:false,pending:false,fault:'',lostAck:''},
    records=new Map<string,unknown>(),objects=new Map<string,any>(),immutable=new Map<string,any>(Object.entries(initial.retained).map(([id,v])=>[initial.beforeInventory[id].physicalId,v])),
    saved:any[]=[],calls:{op:string;input:any}[]=[],observed:Record<string,any>={};let current:any;
  const journal:ReleaseJournal={get:k=>records.get(k),putExclusive:(k,v)=>{assert(!records.has(k));records.set(k,structuredClone(v));}};
  for(const dep of ['disabled-hosts','upstream-iam'])records.set(dep+'/complete',{localOnlyPredecessor:dep});
  const renewalRow=(id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:current.c.projection.template.Resources[id].Type,
    Action:'Modify',Replacement:id==='AdaptiveLaunchOperationalVersion'?'True':'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',
      Name:id==='AdaptiveLaunchOperationalVersion'?'Description':'Environment',RequiresRecreation:id==='AdaptiveLaunchOperationalVersion'?'Always':'Never'},
      Evaluation:'Static',ChangeSource:'DirectModification'}]}}),
    views=()=>({StackName:bindingStack,StackId:current.stackId,ChangeSetId:current.changeId,ChangeSetName:current.name,Description:'Adaptive release '+releaseHash(current.plan),
    CreationTime:new Date(1000000).toISOString(),Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',
    Changes:current.c.effects.added.length?current.c.effects.added.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:current.c.projection.template.Resources[id].Type,Action:'Add'}})):
      current.c.effects.modified.map(renewalRow)});
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: '+op);let r:any;
    if(['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op)){
      const key=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';assert(records.has(current.plan.phase+'/'+key+'-intent'));}
    switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,
        RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:state.executed&&state.pending&&q.StackName===bindingStack?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.StackName===bindingOther?initial.other:q.ChangeSetName?current.c.projection.template:state.template)};break;
      case 'cloudformation:list-stack-resources':{const values=Object.entries(q.StackName===bindingOther?initial.otherInventory:state.inventory),offset=q.NextToken?100:0;
        r={StackResourceSummaries:values.slice(offset,offset+100).map(([id,v])=>({LogicalResourceId:id,PhysicalResourceId:v.physicalId,ResourceType:v.type,ResourceStatus:'CREATE_COMPLETE'})),...(values.length>offset+100?{NextToken:'next'}:{})};break;}
      case 'ecs:list-tasks':r={taskArns:[]};break;case 'stepfunctions:list-executions':r={executions:[]};break;
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;
      case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert(!objects.has(String(q.Key)));r={VersionId:'LOCAL_'+current.plan.phase};
        objects.set(String(q.Key),{...r,Body:Buffer.from(q.Body as Uint8Array),ContentLength:(q.Body as Uint8Array).length,ChecksumSHA256:q.ChecksumSHA256,ServerSideEncryption:'aws:kms'});break;
      case 's3:get-object':{r=objects.get(String(q.Key));assert(r);if(q.VersionId)assert.equal(q.VersionId,r.VersionId);r=structuredClone(r);if(state.fault==='capsule-drift'&&String(q.Key).startsWith('adaptive-launch/'))r.Body=Buffer.from('{}');break;}
      case 'cloudformation:create-change-set':assert(!current.created);current.created=true;r={Id:current.changeId,StackId:current.stackId};break;
      case 'cloudformation:describe-change-set':r=views();if(state.fault==='extra-change'&&q.IncludePropertyValues)r.Changes.push(r.Changes[0]);break;
      case 'cloudformation:execute-change-set':assert(!state.executed);state.executed=true;state.template=structuredClone(current.c.projection.template);
        for(const id of current.c.effects.added){const v=state.template.Resources[id],p=v.Properties;
          let physicalId=p.RoleName??p.LogGroupName??p.FunctionName??`arn:aws:states:us-east-1:${account}:stateMachine:${p.StateMachineName}`;
          if(v.Type==='AWS::StepFunctions::StateMachineVersion'){physicalId=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-adaptive-controller:37`;
            immutable.set(physicalId,workflowSnapshot(state.template,'AdaptiveControllerWorkflow',physicalId,'LOCAL_CONTROLLER_REVISION'));}
          if(v.Type==='AWS::Lambda::Version'){physicalId=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-launch:49`;immutable.set(physicalId,launchFunction('49',p.Description));}
          state.inventory[id]={type:v.Type,physicalId};}
        if(current.c.input.recipe.phase==='launch-binding'&&current.c.projection.added.length===0&&state.fault!=='version-not-replaced'){
          const id='AdaptiveLaunchOperationalVersion',p=state.template.Resources[id].Properties,
            physicalId=state.fault==='foreign-version-identity'?`arn:aws:lambda:us-east-1:${account}:function:foreign:50`:
              `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-launch:50`;
          state.inventory[id]={type:'AWS::Lambda::Version',physicalId};immutable.set(physicalId,launchFunction('50',p.Description));}
        r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:[]};break;
      case 'lambda:get-function-concurrency':{const p=Object.values<any>(state.template.Resources).find(v=>v.Type==='AWS::Lambda::Function'&&v.Properties.FunctionName===q.FunctionName)?.Properties;assert(p);
        r={ReservedConcurrentExecutions:state.fault==='active-before'?1:p.ReservedConcurrentExecutions};break;}
      case 'lambda:get-alias':r={FunctionVersion:state.fault==='alias-drift'?'99':state.inventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1)};break;
      case 'lambda:get-function':{
        if(String(q.FunctionName).startsWith('arn:')){r=immutable.get(String(q.FunctionName));assert(r);}
        else if(q.FunctionName==='adaptive-rho-dev-adaptive-launch')r=launchFunction('$LATEST','');
        else{const role=adaptiveReleaseHosts.find(k=>q.FunctionName==='adaptive-rho-dev-adaptive-'+k);assert(role);r=structuredClone(initial.snapshots[role].function);
          r.Configuration.FunctionArn=r.Configuration.FunctionArn.replace(/:\d+$/,'');r.Configuration.Version='$LATEST';r.Configuration.Description=state.template.Resources['Adaptive'+title(role)+'Function'].Properties.Description??'';}
        r=structuredClone(r);if(state.fault==='retained-drift'&&String(q.FunctionName).startsWith('arn:')&&!String(q.FunctionName).includes('adaptive-launch:'))r.Configuration.Timeout++;
        if(state.fault==='launch-drift'&&state.executed&&String(q.FunctionName).includes('adaptive-launch'))r.Configuration.MemorySize++;
        break;}
      case 'stepfunctions:describe-state-machine':r=immutable.get(String(q.stateMachineArn));if(!r){const version=immutable.get(state.inventory.AdaptiveControllerWorkflowVersion.physicalId);r={...version,stateMachineArn:q.stateMachineArn};}
        r=structuredClone(r);if(state.fault==='workflow-drift')r.definition='{}';break;
      default:throw Error('unsupported binding simulator API '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost acknowledgement');}return structuredClone(r);
  };
  function launchFunction(version:string,description:string){const p=state.template.Resources.AdaptiveLaunchFunction.Properties;
    return {Configuration:{FunctionName:p.FunctionName,FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:${p.FunctionName}${version==='$LATEST'?'':':'+version}`,
      Version:version,Description:description,State:state.fault==='new-version-inactive'&&version!=='$LATEST'?'Inactive':'Active',LastUpdateStatus:'Successful',PackageType:'Image',Role:`arn:aws:iam::${account}:role/${p.FunctionName}`,
      MemorySize:p.MemorySize,Timeout:p.Timeout,Architectures:p.Architectures,Environment:p.Environment,EphemeralStorage:p.EphemeralStorage,ImageConfigResponse:{ImageConfig:p.ImageConfig},
      LoggingConfig:{LogGroup:state.template.Resources.AdaptiveLaunchLog.Properties.LogGroupName}},Code:{ResolvedImageUri:p.Code.ImageUri}};}
  function begin(phase:'controller-binding'|'launch-binding',renewedDeadline?:number){
    const input=structuredClone(initial);input.before=structuredClone(state.template);input.beforeInventory=structuredClone(state.inventory);
    for(const [id,v] of Object.entries<any>(input.before.Resources))if(id.startsWith('Adaptive')&&v.Type==='AWS::Lambda::Version'&&!input.retained[id]){
      const actual=immutable.get(input.beforeInventory[id].physicalId);assert(actual,'missing immutable retained fixture: '+id);input.retained[id]=structuredClone(actual);}
    if(renewedDeadline!==undefined){assert.equal(phase,'launch-binding');input.controllerPlan=structuredClone(initial.plan);input.plan.deadline=renewedDeadline;}
    if(phase==='launch-binding'){const workflow=observed['controller-binding'].workflow,capsule=bindingCapsule(input,workflow);input.recipe={phase,workflow,...capsule};
      const ref=JSON.parse(capsule.reference);objects.set(ref.key,{VersionId:ref.version,Body:Buffer.from(capsule.capsuleRaw),ContentLength:ref.bytes,ServerSideEncryption:'AES256'});}
    const c=composeAdaptiveBindingRelease(input),plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase,stack:bindingStack,
      approvalId:'LOCAL-BINDING-NOT-AWS-AUTHORITY',inputHash:c.inputHash,templateHash:c.templateHash,baselineHash:c.baselineHash,otherStackHash:releaseHash(input.other),
      reviewedEffectsHash:c.reviewedEffectsHash,issuedAt:900,expiresAt:2000,dependencyReceipts:Object.fromEntries(adaptiveReleaseDependencies[phase].map(k=>[k,releaseHash(records.get(k+'/complete'))]))};
    const name=adaptiveReleaseChangeSetName(plan);current={c,plan,name,created:false,stackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${bindingStack}/synthetic`,changeId:`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`};state.executed=false;
    const ports=()=>createAdaptiveBindingReleasePorts(plan,input,{call,now:()=>1000,permissions:async c=>({at:1000,inputHash:c.plan.inputHash,policyReadbackHash:releaseHash('LOCAL_PERMISSION_FIXTURE')}),
      save:(label,value)=>{saved.push({label,value});if(label===phase+'-readback')observed[phase]=JSON.parse(JSON.stringify((value as any).readback.qualified).replaceAll('<ACCOUNT_ID>',account));}});
    return {input,c,plan,ports,run:(mode:'execute'|'prepare'|'reconcile'='execute')=>advanceReleaseTransaction(plan,journal,ports(),mode,mode==='reconcile'?undefined:releaseHash(plan))};
  }
  return {initial,state,begin,journal,records,saved,calls,observed,immutable,objects,views};
}
