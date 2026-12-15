/** Local final-phase simulator. Independent accepted predecessor branches are
 * merged as synthetic input, NOT proof of the still-pending production driver. */
import assert from 'node:assert/strict';
import {upstreamIamSimulator} from './scientific-upstream-iam-release.js';
import {executionCutoverSimulator} from './adaptive-execution-cutover.js';
import {bindingStack as executionStack,bindingOther as controlStack,bindingAccount as account} from './adaptive-binding-release.js';
import {functionSnapshot,workflowSnapshot} from './scientific-upstream-release.js';
import {scientificUpstreamRegistryItemV2} from '../../lib/scientific-upstream-registry-v2.js';
import {releaseHash,advanceReleaseTransaction,adaptiveReleaseDependencies,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {composeFinalCutoverRelease,createFinalCutoverPorts,type FinalCutoverInput} from '../../scripts/support/adaptive-final-cutover-ports.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall} from '../../scripts/support/adaptive-release-cfn-transport.js';
import {resolveReleaseIamValue} from '../../scripts/support/adaptive-release-iam-readback.js';
export async function finalCutoverSimulator(){
  const iam=await upstreamIamSimulator(),adaptive=await executionCutoverSimulator();assert.equal((await iam.run()).status,'complete');assert.equal((await adaptive.run()).status,'complete');
  const execution=structuredClone(iam.state.template),ei=structuredClone(iam.state.inventory);
  for(const [id,v]of Object.entries<any>(adaptive.state.template.Resources))if(!id.startsWith('ScientificV2')){execution.Resources[id]=v;ei[id]=adaptive.state.inventory[id];}
  const state={execution,ei,control:structuredClone(iam.input.other),ci:structuredClone(iam.input.otherInventory),executed:false,created:false,creating:false,pending:false,fault:'',lostAck:''},
    records=new Map(iam.prior.records),calls:{op:string;input:any}[]=[],saved:any[]=[],objects=new Map<string,any>(),journal={get:(k:string)=>records.get(k),putExclusive:(k:string,v:unknown)=>{assert(!records.has(k));records.set(k,structuredClone(v));}};
  records.set('execution-cutover/complete',adaptive.previous.records.get('execution-cutover/complete'));
  const profile=iam.input.profile,row=scientificUpstreamRegistryItemV2(profile,iam.input.binding),retained=iam.input.retained,observations:any={};
  for(const [kind,arn]of Object.entries(iam.c.expected)){const id=Object.keys(retained).find(k=>iam.input.beforeInventory[k].physicalId===arn)!;observations[kind]={function:structuredClone(retained[id]),concurrency:{ReservedConcurrentExecutions:0}};}
  const parent={parentCampaign:profile.campaignId,configurationHash:profile.configurationHash,dispatcherFunction:observations.Dispatcher.function,
    launchArn:adaptive.c.projection.launchArn,completionGateArn:adaptive.input.cutover.plan.completionFunctionArn,executionTimeoutSeconds:1800,upstreamRegistryRow:row};
  const ref=profile.plan;objects.set(ref.key,{VersionId:ref.version,ContentLength:ref.bytes,ServerSideEncryption:'AES256',Body:Buffer.from(iam.input.planRaw)});
  let current:any;
  const views=(detailed=false)=>{const Changes=current.c.projection.modified.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:current.c.projection.template.Resources[id].Type,Action:'Modify',Replacement:'False',PolicyAction:'Retain',Scope:['Properties'],
      Details:current.c.effects.changed[id].map((Name:string)=>({Target:{Attribute:'Properties',Name,RequiresRecreation:'Never'}}))}}));
    if(detailed&&current.plan.phase==='upstream-activation')for(const LogicalResourceId of ['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'])Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId,ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],
      Details:[{Target:{Attribute:'Properties',Name:'Definition',Path:'/Properties/Definition',RequiresRecreation:'Never'},Evaluation:'Static',ChangeSource:'DirectModification'}]}} as any);
    return {StackName:current.plan.stack,StackId:current.stackId,ChangeSetId:current.changeId,ChangeSetName:current.name,Description:'Adaptive release '+releaseHash(current.plan),CreationTime:new Date(1000000).toISOString(),
      Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',Changes};};
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: '+op);let r:any;
    if(['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op)){const key=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';assert(records.has(current.plan.phase+'/'+key+'-intent'));}
    const all={Resources:{...state.execution.Resources,...state.control.Resources}},inv={...state.ei,...state.ci},resolve=(v:any)=>resolveReleaseIamValue(v,all,inv,account);
    if(op.startsWith('iam:')){
      const id=Object.keys(all.Resources).find(k=>all.Resources[k].Type==='AWS::IAM::Role'&&all.Resources[k].Properties.RoleName===q.RoleName),p=id?all.Resources[id].Properties:undefined,
        policyId=Object.keys(inv).find(k=>inv[k].physicalId===q.PolicyArn),policy=policyId?all.Resources[policyId].Properties:undefined;
      const policies=p?[...(p.Policies??[]),...Object.values<any>(all.Resources).filter(x=>x.Type==='AWS::IAM::Policy'&&x.Properties.Roles?.some((v:any)=>v.Ref===id)).map(x=>x.Properties)]:[];
      switch(op){
        case 'iam:get-role':assert(p);r={Role:{RoleName:p.RoleName,Path:'/',Arn:`arn:aws:iam::${account}:role/${p.RoleName}`,AssumeRolePolicyDocument:resolve(p.AssumeRolePolicyDocument)}};break;
        case 'iam:list-role-policies':r={PolicyNames:policies.map((x:any)=>x.PolicyName),IsTruncated:false};break;
        case 'iam:list-attached-role-policies':assert(p);r={AttachedPolicies:(p.ManagedPolicyArns??[]).map((x:any)=>({PolicyArn:resolve(x)})),IsTruncated:false};break;
        case 'iam:get-role-policy':r={RoleName:q.RoleName,PolicyName:q.PolicyName,PolicyDocument:resolve(policies.find((x:any)=>x.PolicyName===q.PolicyName).PolicyDocument)};if(state.fault==='parent-iam'&&q.RoleName==='adaptive-rho-dev-scientific-v2-workflow')r.PolicyDocument={};break;
        case 'iam:get-policy':assert(policy);r={Policy:{Arn:q.PolicyArn,PolicyName:policy.ManagedPolicyName,IsAttachable:true,DefaultVersionId:'v7'}};break;
        case 'iam:get-policy-version':assert(policy);r={PolicyVersion:{VersionId:'v7',IsDefaultVersion:true,Document:resolve(policy.PolicyDocument)}};if(state.fault==='upstream-iam')r.PolicyVersion.Document={};break;
        default:throw Error(op);
      }
    }else switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:state.executed&&state.pending&&q.StackName===current.plan.stack?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.ChangeSetName?current.c.projection.template:q.StackName===executionStack?state.execution:state.control)};break;
      case 'cloudformation:list-stack-resources':{const rows=Object.entries(q.StackName===executionStack?state.ei:state.ci),offset=q.NextToken?100:0;r={StackResourceSummaries:rows.slice(offset,offset+100).map(([id,v])=>({LogicalResourceId:id,PhysicalResourceId:v.physicalId,ResourceType:v.type,ResourceStatus:'CREATE_COMPLETE'})),...(rows.length>offset+100?{NextToken:'second'}:{})};break;}
      case 'ecs:list-tasks':r={taskArns:state.fault==='active-task'?['ACTIVE']:[]};break;case 'stepfunctions:list-executions':r={executions:state.fault==='active-workflow'?[{}]:[]};break;
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert(!objects.has(String(q.Key)));r={VersionId:'LOCAL_'+current.plan.phase};objects.set(String(q.Key),{...r,Body:Buffer.from(q.Body as Uint8Array),ContentLength:(q.Body as Uint8Array).length,ChecksumSHA256:q.ChecksumSHA256,ServerSideEncryption:'aws:kms'});break;
      case 's3:get-object':r=objects.get(String(q.Key));assert(r);if(q.VersionId)assert.equal(q.VersionId,r.VersionId);r=structuredClone(r);if(state.fault==='plan-bytes'&&q.Key===ref.key)r.Body=Buffer.from('{}');break;
      case 'cloudformation:create-change-set':assert(!state.created);state.created=true;r={Id:current.changeId,StackId:current.stackId};break;
      case 'cloudformation:describe-change-set':r=views(Boolean(q.IncludePropertyValues));if(state.fault==='extra-change'&&q.IncludePropertyValues)r.Changes.push(r.Changes[0]);
        if(state.fault==='controller-dependency-metadata'&&q.IncludePropertyValues){const row=r.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow');row.ResourceChange.Details[0].Target.RequiresRecreation='Always';}
        if(state.fault==='scientific-workflow-dependency-metadata'&&q.IncludePropertyValues){const row=r.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion');row.ResourceChange.Details[0].ChangeSource='ResourceReference';}
        if(state.fault==='scientific-workflow-dependency-partial'&&q.IncludePropertyValues)r.Changes=r.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId!=='ScientificV2LaunchWorkflow');
        if(state.fault==='controller-dependency-extra'&&q.IncludePropertyValues)r.Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:'UnknownDependency',ResourceType:'AWS::StepFunctions::StateMachine',Action:'Modify',Replacement:'False',Scope:['Properties'],Details:[]}});break;
      case 'cloudformation:execute-change-set':assert(!state.executed);state.executed=true;if(current.plan.phase==='parent-cutover')state.control=structuredClone(current.c.projection.template);else state.execution=structuredClone(current.c.projection.template);r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:[]};break;
      case 'dynamodb:get-item':r={Item:Object.fromEntries(Object.entries(row).map(([k,v])=>[k,{S:v}]))};if(state.fault==='registry')r.Item.digest.S=releaseHash('drift');if(state.fault==='registry-missing')r={};break;
      case 'lambda:get-function':{const retainedId=Object.keys(retained).find(k=>iam.input.beforeInventory[k].physicalId===q.FunctionName);if(retainedId)r=retained[retainedId];else{const id=Object.keys(state.execution.Resources).find(k=>state.execution.Resources[k].Type==='AWS::Lambda::Function'&&state.execution.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);r=functionSnapshot(state.execution,id,'$LATEST');}
        r=structuredClone(r);if(state.fault==='function-drift'&&state.executed)r.Configuration.Timeout++;break;}
      case 'lambda:get-function-concurrency':{const id=Object.keys(state.execution.Resources).find(k=>state.execution.Resources[k].Type==='AWS::Lambda::Function'&&state.execution.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);r={ReservedConcurrentExecutions:state.execution.Resources[id].Properties.ReservedConcurrentExecutions};if(state.fault==='concurrency'&&state.executed)r.ReservedConcurrentExecutions=7;break;}
      case 'ecs:describe-task-definition':r=structuredClone(Object.values<any>(iam.input.tasks).find(v=>v.taskDefinition.taskDefinitionArn===q.taskDefinition));assert(r);if(state.fault==='task-inactive')r.taskDefinition.status='INACTIVE';break;
      case 'stepfunctions:describe-state-machine':{const id=Object.keys(retained).find(k=>iam.input.beforeInventory[k].physicalId===q.stateMachineArn);if(id)r=retained[id];else{
        const p=state.control.Resources.ScientificV2Workflow80641A01.Properties;r={stateMachineArn:q.stateMachineArn,name:p.StateMachineName,type:'STANDARD',status:'ACTIVE',roleArn:resolve(p.RoleArn),definition:resolve(p.DefinitionString),
          loggingConfiguration:{level:p.LoggingConfiguration.Level,includeExecutionData:p.LoggingConfiguration.IncludeExecutionData,destinations:p.LoggingConfiguration.Destinations.map((v:any)=>({cloudWatchLogsLogGroup:{logGroupArn:resolve(v.CloudWatchLogsLogGroup.LogGroupArn)}}))},tracingConfiguration:{enabled:false}};}
        r=structuredClone(r);if(state.fault==='parent-graph'&&q.stateMachineArn===state.ci.ScientificV2Workflow80641A01.physicalId)r.definition='{}';break;}
      default:throw Error('unsupported final cutover API '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost acknowledgement');}return structuredClone(r);
  };
  function begin(phase:FinalCutoverInput['phase']){
    const isParent=phase==='parent-cutover',input:FinalCutoverInput={account,phase,before:structuredClone(isParent?state.control:state.execution),other:structuredClone(isParent?state.execution:state.control),
      beforeInventory:structuredClone(isParent?state.ci:state.ei),otherInventory:structuredClone(isParent?state.ei:state.ci),profile,row,planRaw:iam.input.planRaw,observations,retained,tasks:iam.input.tasks,
      parent,parentBaseline:iam.input.other,parentBaselineHash:releaseHash(iam.input.other)},c=composeFinalCutoverRelease(input),stack=isParent?controlStack:executionStack,
      plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase,stack,approvalId:'LOCAL-FINAL-CUTOVER-NOT-AWS-AUTHORITY',inputHash:c.inputHash,templateHash:c.templateHash,baselineHash:c.baselineHash,
        otherStackHash:releaseHash(input.other),reviewedEffectsHash:c.reviewedEffectsHash,issuedAt:900,expiresAt:2000,dependencyReceipts:Object.fromEntries(adaptiveReleaseDependencies[phase].map(k=>[k,releaseHash(records.get(k+'/complete'))]))};
    const name=adaptiveReleaseChangeSetName(plan);current={c,plan,name,stackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${stack}/synthetic`,changeId:`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`};state.executed=false;state.created=false;
    const ports=()=>createFinalCutoverPorts(plan,input,{call,now:()=>1000,permissions:async()=>({at:1000,inputHash:c.inputHash,policyReadbackHash:releaseHash('SYNTHETIC')}),
      readiness:async()=>({at:state.fault==='stale-readiness'?0:1000,inputHash:c.inputHash,adaptiveReadbackHash:releaseHash('SYNTHETIC'),financialEvidenceHash:releaseHash('NOT_FINANCIAL_PASS'),quiescenceEvidenceHash:releaseHash('SYNTHETIC'),approvalEvidenceHash:releaseHash('NOT_AUTHORITY')}),
      save:(label,value)=>saved.push({label,value})});
    return {input,c,plan,ports,run:(mode:'execute'|'prepare'|'reconcile'='execute')=>advanceReleaseTransaction(plan,journal,ports(),mode,mode==='reconcile'?undefined:releaseHash(plan))};
  }
  return {state,begin,records,journal,calls,saved,views};
}
