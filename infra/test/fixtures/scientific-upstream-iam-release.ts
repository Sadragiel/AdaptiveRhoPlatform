/** End-to-end local protocol simulator. It first runs all five predecessor
 * adapters; resulting receipts/observations feed the IAM adapter. No AWS. */
import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {upstreamReleaseSimulator,upstreamReleasePhases,syntheticAccount as account,executionStack,controlStack,workflowSnapshot,functionSnapshot} from './scientific-upstream-release.js';
import {upstreamFixture} from './scientific-upstream.js';
import {advanceReleaseTransaction,releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {scientificUpstreamStages} from '../../lib/scientific-upstream-registry-v2.js';
import {composeUpstreamIamRelease,createUpstreamIamReleasePorts,type UpstreamIamReleaseInput} from '../../scripts/support/scientific-upstream-iam-release-ports.js';
import {resolveReleaseIamValue} from '../../scripts/support/adaptive-release-iam-readback.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall} from '../../scripts/support/adaptive-release-cfn-transport.js';
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export async function upstreamIamSimulator(dependent=false){
  const initial=upstreamFixture(),campaignId='v2-adaptive-acceptance-20260917',
    raw=readFileSync(resolve(__dirname,'../../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/publication/launch-plan.redacted.json'),'utf8')
      .replaceAll('<ACCOUNT_ID>',account).replaceAll(initial.profile.campaignId,campaignId),launchPlan=JSON.parse(raw),planRaw=JSON.stringify(launchPlan),hash=releaseHash(launchPlan),
    reference={key:`scientific-v2/launch-plans/${campaignId}/${hash.slice(7)}.json`,version:'LOCAL_PUBLISHED_PLAN',sha256:hash,bytes:Buffer.byteLength(planRaw)},
    prior=upstreamReleaseSimulator(undefined,reference);
  let last:any;for(const phase of upstreamReleasePhases){last=prior.begin(phase);assert.equal((await advanceReleaseTransaction(last.plan,prior.journal,last.ports(),'execute',releaseHash(last.plan))).status,'complete');}
  const before=structuredClone(prior.state.template),beforeInventory=structuredClone(prior.state.inventory),
    profile=JSON.parse(before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE),binding=structuredClone(initial.binding);
  binding.profileHash=releaseHash(profile);binding.launch.campaignId=campaignId;binding.launch.plan=reference;
  const hosts=prior.observed['registered-upstream-hosts'],flows=prior.observed['upstream-workflows'].workflows;
  binding.launch.controllerArn=hosts.functions.Controller.function.Configuration.FunctionArn;
  binding.launch.workflowArn=flows.ScientificV2LaunchWorkflow.stateMachineArn;
  binding.launch.observerPlan.functionArn=hosts.functions.Observer.function.Configuration.FunctionArn;
  binding.launch.observerPlan.workflowVersionArn=flows.ScientificV2ObserverWorkflow.stateMachineArn;
  binding.dispatcher.dispatcherArn=hosts.functions.Dispatcher.function.Configuration.FunctionArn;
  Object.assign(binding.dispatcher.observer,{campaignId,scopeHash:profile.scopeHash,pin:profile.validator,completion:profile.completion,observerPlan:structuredClone(binding.launch.observerPlan)});
  const retained:Record<string,any>={},tasks:Record<string,any>={};
  for(const [id,v]of Object.entries<any>(before.Resources))if(id.startsWith('ScientificV2')&&['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(v.Type))retained[id]=structuredClone(prior.immutable.get(beforeInventory[id].physicalId));
  for(const stage of scientificUpstreamStages){const id='ScientificV2'+title(stage)+'Task',p=before.Resources[id].Properties,arn=beforeInventory[id].physicalId;
    const convert=(v:any):any=>Array.isArray(v)?v.map(convert):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k[0].toLowerCase()+k.slice(1),convert(x)])):v;
    tasks[id]={taskDefinition:{...convert(resolveReleaseIamValue(p,before,beforeInventory,account)),taskDefinitionArn:arn,revision:Number(arn.split(':').at(-1)),status:'ACTIVE',registeredBy:'LOCAL_SIMULATOR'},tags:[]};}
  const input:UpstreamIamReleaseInput={account,before,other:last.raw.other,beforeInventory,otherInventory:last.raw.otherInventory,original:initial.b,originalHash:releaseHash(initial.b),profile,binding,planRaw,retained,tasks};
  const c=composeUpstreamIamRelease(input),plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-iam',stack:executionStack,
    approvalId:'LOCAL-IAM-PROTOCOL-NOT-AWS-AUTHORITY',inputHash:c.inputHash,templateHash:c.templateHash,baselineHash:c.baselineHash,otherStackHash:releaseHash(input.other),
    reviewedEffectsHash:c.reviewedEffectsHash,issuedAt:900,expiresAt:2000,dependencyReceipts:{'upstream-workflows':releaseHash(prior.records.get('upstream-workflows/complete'))}},
    name=adaptiveReleaseChangeSetName(plan),stackId=`arn:aws:cloudformation:us-east-1:${account}:stack/${executionStack}/synthetic`,changeId=`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`;
  const state={template:structuredClone(before),inventory:structuredClone(beforeInventory),created:false,executed:false,creating:false,pending:false,fault:'',lostAck:'',dependent,reverseViews:false},
    objects=new Map<string,any>([[reference.key,{VersionId:reference.version,Body:Buffer.from(planRaw),ContentLength:reference.bytes,ServerSideEncryption:'AES256'}]]),
    taskObjects=new Map<string,any>(Object.values(tasks).map(v=>[v.taskDefinition.taskDefinitionArn,structuredClone(v)])),
    immutable=new Map(prior.immutable),saved:any[]=[],calls:{op:string;input:any}[]=[];
  const views=(detailed=true)=>({ChangeSetId:changeId,ChangeSetName:name,StackId:stackId,StackName:executionStack,Description:'Adaptive release '+releaseHash(plan),CreationTime:new Date(1000000).toISOString(),
    Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',
    Changes:[...c.projection.modified,...(state.dependent?(detailed?Object.keys(c.effects.equivalent):Object.keys(c.effects.equivalent).filter(id=>['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].includes(id))):[])].map(id=>{const v=c.projection.template.Resources[id],optional=c.effects.optionalRetainedReplacements.includes(id);
      return {Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:v.Type,Action:'Modify',Replacement:optional?'Conditional':'False',PolicyAction:optional?'ReplaceAndRetain':'Retain',Scope:['Properties'],
        Details:(c.effects.equivalent[id]??[v.Type==='AWS::IAM::Role'?'Policies':'PolicyDocument']).map(Name=>({Target:{Attribute:'Properties',Name,RequiresRecreation:optional?'Always':'Never'}}))}};})});
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: '+op);let r:any;
    if(['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op)){
      const k=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';assert(prior.records.has('upstream-iam/'+k+'-intent'));}
    const resolve=(v:any)=>resolveReleaseIamValue(v,state.template,state.inventory,account);
    if(op.startsWith('iam:')){
      const role=Object.values<any>(state.template.Resources).find(v=>v.Type==='AWS::IAM::Role'&&v.Properties.RoleName===q.RoleName)?.Properties;
      const policyId=Object.keys(state.inventory).find(k=>state.inventory[k].physicalId===q.PolicyArn),p=policyId?state.template.Resources[policyId].Properties:undefined;
      const version=state.executed?'v7':'v5';
      switch(op){
        case 'iam:get-role':assert(role);r={Role:{RoleName:role.RoleName,Arn:`arn:aws:iam::${account}:role/${role.RoleName}`,Path:'/',AssumeRolePolicyDocument:encodeURIComponent(JSON.stringify(resolve(role.AssumeRolePolicyDocument)))}};
          if(state.fault==='trust-drift')r.Role.AssumeRolePolicyDocument='{}';if(state.fault==='boundary-drift')r.Role.PermissionsBoundary={PermissionsBoundaryArn:'UNAPPROVED'};break;
        case 'iam:list-role-policies':assert(role);r={PolicyNames:(role.Policies??[]).map((p:any)=>p.PolicyName),IsTruncated:state.fault==='partial-iam'};if(state.fault==='extra-inline')r.PolicyNames.push('UNAPPROVED');break;
        case 'iam:list-attached-role-policies':assert(role);r={AttachedPolicies:(role.ManagedPolicyArns??[]).map((v:any)=>({PolicyArn:resolve(v)})),IsTruncated:false};if(state.fault==='extra-managed')r.AttachedPolicies.push({PolicyArn:'UNAPPROVED'});break;
        case 'iam:get-role-policy':assert(role);r={RoleName:q.RoleName,PolicyName:q.PolicyName,PolicyDocument:resolve(role.Policies.find((v:any)=>v.PolicyName===q.PolicyName).PolicyDocument)};
          if(state.fault==='inline-drift'&&state.executed)r.PolicyDocument={Version:'2012-10-17',Statement:[]};break;
        case 'iam:get-policy':assert(p);r={Policy:{Arn:q.PolicyArn,PolicyName:p.ManagedPolicyName,IsAttachable:true,DefaultVersionId:version}};break;
        case 'iam:get-policy-version':assert(p);assert.equal(q.VersionId,version);r={PolicyVersion:{VersionId:version,IsDefaultVersion:true,Document:encodeURIComponent(JSON.stringify(resolve(p.PolicyDocument)))}};
          if(state.fault==='managed-drift'&&state.executed)r.PolicyVersion.Document='{}';break;
        default:throw Error('unsupported IAM API '+op);
      }
    }else switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:state.pending&&state.executed&&q.StackName===executionStack?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.StackName===controlStack?input.other:q.ChangeSetName?c.projection.template:state.template)};break;
      case 'cloudformation:list-stack-resources':{const rows=Object.entries(q.StackName===controlStack?input.otherInventory:state.inventory),offset=q.NextToken?100:0;
        r={StackResourceSummaries:rows.slice(offset,offset+100).map(([id,v])=>({LogicalResourceId:id,PhysicalResourceId:v.physicalId,ResourceType:v.type,ResourceStatus:'CREATE_COMPLETE'})),...(rows.length>offset+100?{NextToken:'second'}:{})};break;}
      case 'ecs:list-tasks':r={taskArns:[]};break;case 'stepfunctions:list-executions':r={executions:[]};break;
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert(!objects.has(String(q.Key)));r={VersionId:'LOCAL_IAM_TEMPLATE'};objects.set(String(q.Key),{...r,Body:Buffer.from(q.Body as Uint8Array),ContentLength:(q.Body as Uint8Array).length,ChecksumSHA256:q.ChecksumSHA256,ServerSideEncryption:'aws:kms'});break;
      case 's3:get-object':r=objects.get(String(q.Key));assert(r);if(q.VersionId)assert.equal(q.VersionId,r.VersionId);r=structuredClone(r);if(state.fault==='plan-bytes'&&q.Key===reference.key)r.Body=Buffer.from('{}');break;
      case 'cloudformation:create-change-set':assert(!state.created);state.created=true;r={Id:changeId,StackId:stackId};break;
      case 'cloudformation:describe-change-set':r=views(Boolean(q.IncludePropertyValues)!==state.reverseViews);if(state.fault==='extra-change'&&q.IncludePropertyValues)r.Changes.push({...r.Changes[0],ResourceChange:{...r.Changes[0].ResourceChange,LogicalResourceId:'WatchdogRole03EFD797'}});break;
      case 'cloudformation:execute-change-set':assert(!state.executed);state.executed=true;state.template=structuredClone(c.projection.template);
        if(state.dependent)for(const id of c.effects.optionalRetainedReplacements){let arn=state.inventory[id].physicalId.replace(/:\d+$/,':83');
          if(state.fault==='new-task-foreign'&&state.inventory[id].type==='AWS::ECS::TaskDefinition')arn=arn.replace(account,'111111111111');
          if(state.inventory[id].type==='AWS::ECS::TaskDefinition'){const task=structuredClone(tasks[id]);task.taskDefinition.taskDefinitionArn=arn;task.taskDefinition.revision=83;taskObjects.set(arn,task);}
          else immutable.set(arn,workflowSnapshot(state.template,state.template.Resources[id].Properties.StateMachineArn.Ref,arn,'LOCAL_IAM_DEPENDENT_REVISION'));
          state.inventory[id].physicalId=arn;}
        r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:[]};break;
      case 'lambda:get-function-concurrency':r={ReservedConcurrentExecutions:state.fault==='active'?1:0};break;
      case 'lambda:get-alias':r={FunctionVersion:state.inventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1)};break;
      case 'lambda:get-function':r=immutable.get(String(q.FunctionName));if(!r){const id=Object.keys(state.template.Resources).find(k=>state.template.Resources[k].Type==='AWS::Lambda::Function'&&state.template.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);r=functionSnapshot(state.template,id,'$LATEST');}
        r=structuredClone(r);if(state.fault==='latest-drift'&&state.executed&&r.Configuration.Version==='$LATEST')r.Configuration.Timeout++;break;
      case 'stepfunctions:describe-state-machine':r=immutable.get(String(q.stateMachineArn));if(!r){const id=Object.keys(state.inventory).find(k=>state.inventory[k].type==='AWS::StepFunctions::StateMachine'&&state.inventory[k].physicalId===q.stateMachineArn);assert(id);r={...immutable.get(state.inventory[id+'Version'].physicalId),stateMachineArn:q.stateMachineArn};}
        r=structuredClone(r);if(state.fault==='new-workflow-drift'&&state.executed&&String(q.stateMachineArn).endsWith(':83'))r.definition='{}';break;
      case 'ecs:describe-task-definition':r=structuredClone(taskObjects.get(String(q.taskDefinition)));assert(r);
        if(state.fault==='new-task-drift'&&state.executed&&String(q.taskDefinition).endsWith(':83'))r.taskDefinition.cpu='2048';
        if(state.fault==='old-task-inactive'&&state.executed&&!String(q.taskDefinition).endsWith(':83'))r.taskDefinition.status='INACTIVE';break;
      default:throw Error('unsupported simulator API '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost acknowledgement');}return structuredClone(r);
  };
  const ports=()=>createUpstreamIamReleasePorts(plan,input,{call,now:()=>1000,permissions:async ctx=>({at:1000,inputHash:ctx.plan.inputHash,policyReadbackHash:releaseHash('LOCAL_ONLY_NOT_EFFECTIVE_PERMISSION_PASS')}),save:(label,value)=>saved.push({label,value})});
  return {input,c,plan,state,calls,prior,saved,views,ports,run:(mode:'prepare'|'execute'|'reconcile'='execute')=>advanceReleaseTransaction(plan,prior.journal,ports(),mode,mode==='reconcile'?undefined:releaseHash(plan))};
}
