/** Synthetic local responses. Runs the two actual binding adapters first;
 * never represents financial, IAM-authorization or AWS acceptance evidence. */
import assert from 'node:assert/strict';
import {bindingSimulator,bindingAccount as account,bindingStack as stack,bindingOther as other} from './adaptive-binding-release.js';
import {releaseHash,advanceReleaseTransaction,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall} from '../../scripts/support/adaptive-release-cfn-transport.js';
import {resolveReleaseIamValue} from '../../scripts/support/adaptive-release-iam-readback.js';
import {executionCutoverFunctionIds,composeAdaptiveExecutionCutoverRelease,createAdaptiveExecutionCutoverPorts,type ExecutionCutoverReleaseInput} from '../../scripts/support/adaptive-execution-cutover-ports.js';
import {upstreamFunctionProof} from '../../scripts/support/scientific-upstream-release-ports.js';
const watchdogPermission='WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1';
export async function executionCutoverSimulator(dependent=false){
  const previous=bindingSimulator();await previous.begin('controller-binding').run();const binding=previous.begin('launch-binding');await binding.run();
  const before=structuredClone(previous.state.template),beforeInventory=structuredClone(previous.state.inventory),retained:Record<string,any>={},latest:Record<string,any>={};
  for(const [id,v] of Object.entries<any>(before.Resources))if(id.startsWith('Adaptive')&&['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(v.Type))retained[id]=structuredClone(previous.immutable.get(beforeInventory[id].physicalId));
  for(const id of executionCutoverFunctionIds){const p=before.Resources[id].Properties;
    latest[id]={Configuration:{FunctionName:p.FunctionName,FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:${p.FunctionName}`,Version:'$LATEST',
      State:'Active',LastUpdateStatus:'Successful',Description:p.Description??'',Environment:resolveReleaseIamValue(p.Environment??{},before,beforeInventory,account),MemorySize:p.MemorySize??128,Timeout:p.Timeout,
      Role:resolveReleaseIamValue(p.Role,before,beforeInventory,account),PackageType:p.PackageType??'Zip',Architectures:p.Architectures??['x86_64'],
      ...(p.PackageType==='Image'?{ImageConfigResponse:{ImageConfig:p.ImageConfig??{}}}:{Runtime:p.Runtime,Handler:p.Handler,CodeSha256:'SYNTHETIC_CODE_HASH'})},
      Code:p.PackageType==='Image'?{ResolvedImageUri:p.Code.ImageUri}:{}};}
  const recipe=binding.input.recipe;assert.equal(recipe.phase,'launch-binding');const cutover={plan:binding.input.plan,controllerPlan:binding.input.controllerPlan??previous.initial.plan,snapshots:previous.initial.snapshots,
    controllerWorkflow:previous.observed['controller-binding'].workflow,controllerWorkflowArn:previous.observed['controller-binding'].workflow.stateMachineArn,
    launchFunction:previous.observed['launch-binding'].function,launchConcurrency:{ReservedConcurrentExecutions:0},launchReference:recipe.reference,capsuleRaw:recipe.capsuleRaw,
    configurationHash:JSON.parse(JSON.parse(recipe.capsuleRaw).envelope).configurationHash,month:'2026-09',legacyWatchdogPolicyHash:releaseHash(before.Resources.WatchdogRoleDefaultPolicy9C5B5B24.Properties.PolicyDocument)};
  const task=before.Resources.AdaptiveWorkerTask.Properties;
  const worker={taskDefinition:{taskDefinitionArn:beforeInventory.AdaptiveWorkerTask.physicalId,revision:1,status:'ACTIVE',family:task.Family,cpu:task.Cpu,memory:task.Memory,
    networkMode:task.NetworkMode,taskRoleArn:cutover.plan.profile.runtime.taskRole,executionRoleArn:cutover.plan.profile.runtime.executionRole,
    runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},containerDefinitions:[{name:'worker',image:task.ContainerDefinitions[0].Image,
      environment:[{name:'ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL',value:`https://${cutover.plan.profile.gateway.urlDomain}/`}]}]},tags:[]};
  const input:ExecutionCutoverReleaseInput={account,before,other:previous.initial.other,beforeInventory,otherInventory:previous.initial.otherInventory,
    cutover,hostImage:previous.initial.hostImage,timingDecision:previous.initial.timingDecision,retained,latest,worker},c=composeAdaptiveExecutionCutoverRelease(input);
  const plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'execution-cutover',stack,approvalId:'LOCAL-CUTOVER-NOT-AWS-AUTHORITY',
    inputHash:c.inputHash,templateHash:c.templateHash,baselineHash:c.baselineHash,otherStackHash:releaseHash(input.other),reviewedEffectsHash:c.reviewedEffectsHash,
    issuedAt:900,expiresAt:2000,dependencyReceipts:{'launch-binding':releaseHash(previous.records.get('launch-binding/complete'))}};
  const name=adaptiveReleaseChangeSetName(plan),stackId=`arn:aws:cloudformation:us-east-1:${account}:stack/${stack}/synthetic`,changeId=`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`,
    state={template:structuredClone(before),inventory:structuredClone(beforeInventory),created:false,executed:false,creating:false,pending:false,fault:'',lostAck:'',dependent},
    objects=new Map(previous.objects),calls:{op:string;input:any}[]=[],saved:any[]=[],tasks=new Map([[worker.taskDefinition.taskDefinitionArn,structuredClone(worker)]]);
  const views=()=>({StackName:stack,StackId:stackId,ChangeSetId:changeId,ChangeSetName:name,Description:'Adaptive release '+releaseHash(plan),CreationTime:new Date(1000000).toISOString(),
    Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',
    Changes:[...c.effects.added.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:c.projection.template.Resources[id].Type,Action:'Add'}})),
      ...[...c.effects.modified,...(state.dependent?Object.keys(c.effects.equivalent):[])].map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:c.projection.template.Resources[id].Type,Action:'Modify',
        Replacement:c.effects.optionalRetainedReplacements.includes(id)?'Conditional':'False',
        ...(id===watchdogPermission||c.projection.template.Resources[id].Type==='AWS::StepFunctions::StateMachine'?{}:{PolicyAction:c.effects.optionalRetainedReplacements.includes(id)?'ReplaceAndRetain':'Retain'}),Scope:['Properties'],
        Details:(c.effects.changed[id]??c.effects.equivalent[id]).map(Name=>({Target:{Attribute:'Properties',Name,RequiresRecreation:c.effects.optionalRetainedReplacements.includes(id)?'Always':id===watchdogPermission?'Always':'Never'},
          ...(id==='AdaptiveWorkerTask'?{Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:Name==='TaskRoleArn'?'AdaptiveWorkerRole.Arn':'AdaptiveGatewayUrl.FunctionUrl'}:
            id===watchdogPermission?{Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:Name==='FunctionName'?'Watchdog5D8A444B.Arn':'WatchdogScheduleC50FCB48.Arn'}:
            c.projection.template.Resources[id].Type==='AWS::StepFunctions::StateMachine'?{Evaluation:'Static',ChangeSource:'DirectModification'}:{})}))}}))]});
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: '+op);let r:any;
    if(['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op)){const key=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';assert(previous.records.has(plan.phase+'/'+key+'-intent'));}
    const resolve=(v:any)=>resolveReleaseIamValue(v,state.template,state.inventory,account);
    if(op.startsWith('iam:')){
      const id=Object.keys(state.template.Resources).find(k=>state.template.Resources[k].Type==='AWS::IAM::Role'&&state.template.Resources[k].Properties.RoleName===q.RoleName);assert(id);const p=state.template.Resources[id].Properties;
      const policies=[...(p.Policies??[]),...Object.values<any>(state.template.Resources).filter(x=>x.Type==='AWS::IAM::Policy'&&x.Properties.Roles?.some((v:any)=>v.Ref===id)).map(x=>x.Properties)];
      if(op==='iam:get-role')r={Role:{Arn:`arn:aws:iam::${account}:role/${p.RoleName}`,RoleName:p.RoleName,Path:'/',
        RoleId:q.RoleName==='adaptive-rho-dev-adaptive-worker'?cutover.plan.profile.gateway.roleId:'AROA'+'B'.repeat(17),AssumeRolePolicyDocument:resolve(p.AssumeRolePolicyDocument)}};
      else if(op==='iam:list-role-policies')r={PolicyNames:policies.map((x:any)=>x.PolicyName),IsTruncated:false};
      else if(op==='iam:list-attached-role-policies')r={AttachedPolicies:[],IsTruncated:false};
      else if(op==='iam:get-role-policy')r={RoleName:q.RoleName,PolicyName:q.PolicyName,PolicyDocument:resolve(policies.find((x:any)=>x.PolicyName===q.PolicyName).PolicyDocument)};
      else throw Error(op);
      if(state.fault==='iam-drift'&&state.executed&&op==='iam:get-role-policy')r.PolicyDocument={Version:'2012-10-17',Statement:[]};
      if(state.fault==='role-id'&&op==='iam:get-role')r.Role.RoleId='AROA_DIFFERENT';
    }else switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:state.executed&&state.pending&&q.StackName===stack?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.StackName===other?input.other:q.ChangeSetName?c.projection.template:state.template)};break;
      case 'cloudformation:list-stack-resources':{const rows=Object.entries(q.StackName===other?input.otherInventory:state.inventory),offset=q.NextToken?100:0;r={StackResourceSummaries:rows.slice(offset,offset+100).map(([id,v])=>({LogicalResourceId:id,PhysicalResourceId:v.physicalId,ResourceType:v.type,ResourceStatus:'CREATE_COMPLETE'})),...(rows.length>offset+100?{NextToken:'second'}:{})};break;}
      case 'ecs:list-tasks':r={taskArns:state.fault==='active-task'?['ACTIVE']:[]};break;case 'stepfunctions:list-executions':r={executions:[]};break;
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert(!objects.has(String(q.Key)));r={VersionId:'LOCAL_CUTOVER_TEMPLATE'};objects.set(String(q.Key),{...r,Body:Buffer.from(q.Body as Uint8Array),ContentLength:(q.Body as Uint8Array).length,ChecksumSHA256:q.ChecksumSHA256,ServerSideEncryption:'aws:kms'});break;
      case 's3:get-object':r=objects.get(String(q.Key));assert(r);if(q.VersionId)assert.equal(q.VersionId,r.VersionId);r=structuredClone(r);if(state.fault==='capsule-bytes'&&String(q.Key).startsWith('adaptive-launch/'))r.Body=Buffer.from('{}');break;
      case 'cloudformation:create-change-set':assert(!state.created);state.created=true;r={Id:changeId,StackId:stackId};break;
      case 'cloudformation:describe-change-set':r=views();if(state.fault==='extra-change'&&q.IncludePropertyValues)r.Changes.push(r.Changes[0]);break;
      case 'cloudformation:execute-change-set':assert(!state.executed);state.executed=true;state.template=structuredClone(c.projection.template);state.inventory.AdaptiveWatchdogSchedulePermission={type:'AWS::Lambda::Permission',physicalId:'LOCAL_PERMISSION'};
        state.inventory.AdaptiveWatchdogAsyncInvokeConfig={type:'AWS::Lambda::EventInvokeConfig',physicalId:'adaptive-rho-dev-adaptive-watchdog:'+cutover.plan.profile.watchdog.functionVersion};
        if(state.dependent){const revision=structuredClone(worker);revision.taskDefinition.taskDefinitionArn=worker.taskDefinition.taskDefinitionArn.replace(/:\d+$/,':89');revision.taskDefinition.revision=89;
          tasks.set(revision.taskDefinition.taskDefinitionArn,revision);state.inventory.AdaptiveWorkerTask.physicalId=revision.taskDefinition.taskDefinitionArn;}r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:[]};break;
      case 'lambda:get-function':{r=previous.immutable.get(String(q.FunctionName));const retainedVersion=Boolean(r);if(!r){const id=executionCutoverFunctionIds.find(k=>before.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);r=latest[id];}
        r=structuredClone(r);if(state.fault==='function-drift'&&state.executed)r.Configuration.Timeout++;
        if(retainedVersion&&state.executed&&state.fault==='retained-volatile'){r.Configuration.LastModified='2099-01-01T00:00:00.000+0000';r.Configuration.RevisionId='service-owned-new-revision';}
        if(retainedVersion&&state.executed&&state.fault==='retained-code-drift')r.Code.ResolvedImageUri+='-changed';break;}
      case 'lambda:get-function-concurrency':{const id=executionCutoverFunctionIds.find(k=>before.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);r={ReservedConcurrentExecutions:state.template.Resources[id].Properties.ReservedConcurrentExecutions};if(state.fault==='concurrency'&&state.executed)r.ReservedConcurrentExecutions=9;break;}
      case 'lambda:get-alias':r={FunctionVersion:state.executed?cutover.plan.profile.gateway.functionVersion:beforeInventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1)};if(state.fault==='alias-weight')r.RoutingConfig={AdditionalVersionWeights:{'42':0.1}};break;
      case 'lambda:get-function-url-config':r={FunctionUrl:`https://${cutover.plan.profile.gateway.urlDomain}/`,FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`,AuthType:'AWS_IAM',InvokeMode:'BUFFERED'};if(state.fault==='url')r.AuthType='NONE';break;
      case 'lambda:get-policy':r={Policy:JSON.stringify({Version:'2012-10-17',Statement:[{Sid:'LOCAL_PERMISSION',Effect:'Allow',Principal:{Service:'events.amazonaws.com'},Action:'lambda:InvokeFunction',Resource:c.projection.watchdogArn,Condition:{StringEquals:{'AWS:SourceAccount':account},ArnLike:{'AWS:SourceArn':`arn:aws:events:us-east-1:${account}:rule/adaptive-rho-dev-execution-watchdog-tick`}}}]})};if(state.fault==='invocation-policy')r.Policy='{}';break;
      case 'lambda:get-function-event-invoke-config':assert.equal(q.FunctionName,'adaptive-rho-dev-adaptive-watchdog');assert.equal(q.Qualifier,cutover.plan.profile.watchdog.functionVersion);r={FunctionArn:c.projection.watchdogArn,MaximumRetryAttempts:state.fault==='async-invoke-config'?2:0,MaximumEventAgeInSeconds:60};break;
      case 'stepfunctions:describe-state-machine':r=previous.immutable.get(String(q.stateMachineArn))??{...cutover.controllerWorkflow,stateMachineArn:q.stateMachineArn};break;
      case 'ecs:describe-task-definition':r=structuredClone(tasks.get(String(q.taskDefinition)));assert(r);if(state.fault==='old-task-inactive'&&state.executed&&q.taskDefinition===worker.taskDefinition.taskDefinitionArn)r.taskDefinition.status='INACTIVE';if(state.fault==='new-task-drift'&&String(q.taskDefinition).endsWith(':89'))r.taskDefinition.cpu='2048';break;
      case 'events:describe-rule':r={...resolve(state.template.Resources.WatchdogScheduleC50FCB48.Properties),EventBusName:'default',Arn:`arn:aws:events:us-east-1:${account}:rule/adaptive-rho-dev-execution-watchdog-tick`};if(state.fault==='schedule')r.ScheduleExpression='rate(5 minutes)';break;
      case 'events:list-targets-by-rule':r={Targets:resolve(state.template.Resources.WatchdogScheduleC50FCB48.Properties.Targets)};if(state.fault==='targets')r.Targets.push(r.Targets[0]);if(state.fault==='targets-page')r.NextToken='partial';break;
      case 'cloudwatch:describe-alarms':r={MetricAlarms:[{...resolve(state.template.Resources.WatchdogFailureAlarmA41970C0.Properties),ActionsEnabled:true}]};if(state.fault==='alarm')r.MetricAlarms[0].ActionsEnabled=false;break;
      default:throw Error('unsupported cutover API '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost acknowledgement');}return structuredClone(r);
  };
  const ports=()=>createAdaptiveExecutionCutoverPorts(plan,input,{call,now:()=>1000,permissions:async()=>({at:1000,inputHash:c.inputHash,policyReadbackHash:releaseHash('SYNTHETIC_PERMISSION')}),
    readiness:async()=>({at:state.fault==='stale-readiness'?0:1000,inputHash:c.inputHash,financialEvidenceHash:releaseHash('SYNTHETIC_NOT_FINANCIAL_PASS'),quiescenceEvidenceHash:releaseHash('SYNTHETIC_NOT_LIVE'),approvalEvidenceHash:releaseHash('SYNTHETIC_NOT_AUTHORITY'),scheduledWatchdogInvocationsApproved:state.fault==='no-schedule-approval'?false as never:true}),
    save:(label,value)=>saved.push({label,value})});
  return {input,c,plan,state,ports,views,previous,calls,saved,run:(mode:'execute'|'prepare'|'reconcile'='execute')=>advanceReleaseTransaction(plan,previous.journal,ports(),mode,mode==='reconcile'?undefined:releaseHash(plan))};
}
