import {parseControllerPinsV2} from './scientific-controller-host-v2.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import type {LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';
import {parseDispatcherPinsV2,type DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {contentHash} from './cloud-worker-contract.js';
import {scientificVersionStartStatementV2} from './scientific-start-policy-v2.js';
export interface LaunchCodeV2 {bucket:string;key:string;versionId:string;sha256Base64:string;}
export function checkLaunchCodeV2(c:LaunchCodeV2,account:string,kind:'controller'|'launching-dispatcher'){
 const h=Buffer.from(c.sha256Base64,'base64');
 if(h.length!==32||h.toString('base64')!==c.sha256Base64||c.bucket!==`cdk-hnb659fds-assets-${account}-us-east-1`
  ||c.key!==`scientific-v2/${kind}/${h.toString('hex')}.zip`||!c.versionId||c.versionId==='null'||c.versionId.length>1024||/[\x00-\x1f\x7f]/.test(c.versionId))throw Error('invalid launch code version');
 return {S3Bucket:c.bucket,S3Key:c.key,S3ObjectVersion:c.versionId};
}
function bound(p:LaunchAdmissionV2,plan:LaunchPlanV2){
 const grant=parseControllerPinsV2(JSON.stringify(p)),bytes=Buffer.from(JSON.stringify(plan)),q=parseLaunchPlanV2(bytes);
 if(q.account!==grant.controllerArn.split(':')[4]||q.campaignId!==grant.campaignId||q.configurationHash!==grant.configurationHash||bytes.length!==grant.plan.bytes||contentHash(bytes)!==grant.plan.sha256)throw Error('launch plan/grant mismatch');
 return {p:grant,q};
}
/** OFFLINE proposals. Runtime cannot fund/cancel grants, invoke validators,
 * return callbacks, stop tasks, deploy, or write to other campaigns. */
export function scientificLaunchPoliciesV2(grant:LaunchAdmissionV2,plan:LaunchPlanV2){
 const {p,q}=bound(grant,plan),a=q.account,region={StringEquals:{'aws:RequestedRegion':'us-east-1'}};
 const table=`arn:aws:dynamodb:us-east-1:${a}:table/adaptive-rho-dev-control-metadata`,campaign=`SCIENTIFIC_CAMPAIGN#${q.campaignId}`;
 const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${a}-us-east-1/`;
 const keys=(values:string[])=>({...region,'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':values},Null:{'dynamodb:LeadingKeys':'false'}});
 const stmt=(Action:string[],Resource:string|string[],Condition:any=region)=>({Effect:'Allow',Action,Resource,Condition});
 const policy=(Statement:any[])=>({Version:'2012-10-17',Statement});
 const taskArns=Object.values(q.stages).map(s=>s.taskDefinition);
 const grantKeys=[`SCIENTIFIC_LAUNCH_GRANT#${q.campaignId}`,`SCIENTIFIC_OBSERVER_GRANT#${q.campaignId}`,`SCIENTIFIC_VALIDATOR_GRANT#${q.campaignId}`];
 return {
  controller:policy([
   stmt(['dynamodb:GetItem','dynamodb:ConditionCheckItem'],table,keys([campaign,...grantKeys,`ADMISSION#${q.campaignId}`,'EXECUTION_GLOBAL','WATCHDOG',...scientificStagesV2.map(s=>`SCIENTIFIC_WORKER_CLAIM#${q.campaignId}#${s}`)])),
   stmt(['dynamodb:PutItem'],table,keys([campaign])),
   stmt(['dynamodb:UpdateItem'],table,keys(['EXECUTION_GLOBAL'])),
   stmt(['s3:GetObjectVersion'],bucket+p.plan.key,{StringEquals:{'s3:VersionId':p.plan.version}}),
   ...Object.values(q.stages).flatMap(s=>s.settings.map(v=>stmt(['s3:GetObjectVersion'],bucket+v.key,{StringEquals:{'s3:VersionId':v.version_id}}))),
   stmt(['s3:GetObject','s3:GetObjectVersion'],scientificStagesV2.flatMap(s=>{const prefix=bucket+scientificWorkKeyV2(q.campaignId,q.configurationHash,s);return [prefix+'/manifest.json',prefix+'/objects/*'];})),
   stmt(['s3:PutObject'],[bucket+scientificWorkKeyV2(q.campaignId,q.configurationHash,'execution')+'/manifest.json',bucket+scientificWorkKeyV2(q.campaignId,q.configurationHash,'execution')+'/objects/*']),
   stmt(['ecs:DescribeTaskDefinition'],'*'), // ECS action has no resource-level scope.
   stmt(['ecs:RunTask'],taskArns,{...region,ArnEquals:{'ecs:cluster':`arn:aws:ecs:us-east-1:${a}:cluster/adaptive-rho-dev-execution`}}),
   stmt(['ecs:DescribeTasks'],`arn:aws:ecs:us-east-1:${a}:task/adaptive-rho-dev-execution/*`),
   stmt(['ecs:TagResource'],`arn:aws:ecs:us-east-1:${a}:task/adaptive-rho-dev-execution/*`,{StringEquals:{'aws:RequestedRegion':'us-east-1','ecs:CreateAction':'RunTask'}}),
   stmt(['iam:PassRole'],[`arn:aws:iam::${a}:role/adaptive-rho-dev-scientific-image-pull-v2`,...scientificStagesV2.map(s=>`arn:aws:iam::${a}:role/adaptive-rho-dev-scientific-${s}-v2`)],{StringEquals:{'iam:PassedToService':'ecs-tasks.amazonaws.com'}}),
   stmt(['logs:CreateLogStream','logs:PutLogEvents'],`arn:aws:logs:us-east-1:${a}:log-group:/aws/lambda/adaptive-rho-dev-scientific-controller:log-stream:*`)
  ]),
  launchWorkflow:policy([stmt(['lambda:InvokeFunction'],p.controllerArn)]),
  dispatcherAddition:policy([stmt(['dynamodb:GetItem','dynamodb:ConditionCheckItem'],table,keys([`SCIENTIFIC_LAUNCH_GRANT#${q.campaignId}`])),scientificVersionStartStatementV2(p.workflowArn)])
 };
}
/** Nine additions only (including two managed policies to avoid inline limits).
 * No funding or triggers. Numeric versions are a proposed
 * contract, not discovered AWS versions; must be verified after deployment. */
export function scientificLaunchResourcesV2(grant:LaunchAdmissionV2,plan:LaunchPlanV2,code:LaunchCodeV2){
 const {p,q}=bound(grant,plan),policies=scientificLaunchPoliciesV2(p,q),name='adaptive-rho-dev-scientific-controller';
 if(!p.controllerArn.endsWith(':1')||!p.workflowArn.endsWith(':1'))throw Error('initial controller/workflow versions must be planned as 1');
 const machine=p.workflowArn.replace(/:1$/,''),role=(name:string,service:string,policy:any,condition?:any)=>({Type:'AWS::IAM::Role',Properties:{RoleName:name,
  AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:service},Action:'sts:AssumeRole',...(condition?{Condition:condition}:{})}]},Policies:[{PolicyName:'BoundedScientificLaunch',PolicyDocument:policy}]}});
 const variables={SCIENTIFIC_CONTROLLER_PINS:JSON.stringify(p)};if(Buffer.byteLength(JSON.stringify(variables))>4096)throw Error('controller environment too large');
 const parts=[{Version:'2012-10-17',Statement:[] as any[]},{Version:'2012-10-17',Statement:[] as any[]}];
 for(const statement of policies.controller.Statement){const i=JSON.stringify(parts[0]).length<=JSON.stringify(parts[1]).length?0:1;parts[i].Statement.push(statement);}
 if(parts.some(part=>JSON.stringify(part).length>6144))throw Error('controller managed policy exceeds IAM size; review scope');
 const controllerRole:any=role(name,'lambda.amazonaws.com',policies.controller);delete controllerRole.Properties.Policies;
 controllerRole.Properties.ManagedPolicyArns=[{Ref:'ScientificV2ControllerPolicyA'},{Ref:'ScientificV2ControllerPolicyB'}];
 return {
  ScientificV2ControllerPolicyA:{Type:'AWS::IAM::ManagedPolicy',Properties:{ManagedPolicyName:name+'-a',PolicyDocument:parts[0]}},
  ScientificV2ControllerPolicyB:{Type:'AWS::IAM::ManagedPolicy',Properties:{ManagedPolicyName:name+'-b',PolicyDocument:parts[1]}},
  ScientificV2ControllerRole:controllerRole,
  ScientificV2ControllerLogs:{Type:'AWS::Logs::LogGroup',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{LogGroupName:`/aws/lambda/${name}`,RetentionInDays:14}},
  ScientificV2ControllerFunction:{Type:'AWS::Lambda::Function',DependsOn:['ScientificV2ControllerLogs'],Properties:{FunctionName:name,Runtime:'nodejs22.x',Handler:'index.handler',Architectures:['x86_64'],MemorySize:2048,Timeout:30,ReservedConcurrentExecutions:1,EphemeralStorage:{Size:512},Role:{'Fn::GetAtt':['ScientificV2ControllerRole','Arn']},Code:checkLaunchCodeV2(code,q.account,'controller'),Environment:{Variables:variables},LoggingConfig:{LogGroup:`/aws/lambda/${name}`,LogFormat:'Text'},TracingConfig:{Mode:'PassThrough'}}},
  ScientificV2ControllerVersion:{Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{FunctionName:{Ref:'ScientificV2ControllerFunction'},CodeSha256:code.sha256Base64}},
  ScientificV2LaunchWorkflowRole:role('adaptive-rho-dev-scientific-launch-workflow','states.amazonaws.com',policies.launchWorkflow,{StringEquals:{'aws:SourceAccount':q.account},ArnEquals:{'aws:SourceArn':machine}}),
  ScientificV2LaunchWorkflow:{Type:'AWS::StepFunctions::StateMachine',DependsOn:['ScientificV2ControllerVersion'],Properties:{StateMachineName:'adaptive-rho-dev-scientific-launch',StateMachineType:'STANDARD',RoleArn:{'Fn::GetAtt':['ScientificV2LaunchWorkflowRole','Arn']},Definition:scientificLaunchWorkflowV2(p.controllerArn),LoggingConfiguration:{Level:'OFF',IncludeExecutionData:false},TracingConfiguration:{Enabled:false}}},
  ScientificV2LaunchWorkflowVersion:{Type:'AWS::StepFunctions::StateMachineVersion',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{StateMachineArn:{Ref:'ScientificV2LaunchWorkflow'},StateMachineRevisionId:{'Fn::GetAtt':['ScientificV2LaunchWorkflow','StateMachineRevisionId']}}}
 };
}
/** Generates the updated dispatch function properties and policy ADDITION, not a
 * policy replacement. Caller must preserve old Lambda versions and all other
 * resources. Existing observation-only package remains untouched. */
export function launchingDispatcherUpdateV2(pins:DispatcherPinsV2,grant:LaunchAdmissionV2,plan:LaunchPlanV2,code:LaunchCodeV2){
 const p=parseDispatcherPinsV2(JSON.stringify(pins));bound(grant,plan);
 if(p.observer.account!==plan.account||p.observer.campaignId!==plan.campaignId||p.observer.configurationHash!==plan.configurationHash||p.dispatcherArn.endsWith(':1'))throw Error('new matching dispatcher version required');
 const variables={SCIENTIFIC_DISPATCHER_PINS:JSON.stringify(p),SCIENTIFIC_LAUNCH_PINS:JSON.stringify(grant)};
 if(Object.entries(variables).reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v),0)>4096)throw Error('dispatcher environment too large');
 return {Code:checkLaunchCodeV2(code,plan.account,'launching-dispatcher'),Environment:{Variables:variables},policyAddition:scientificLaunchPoliciesV2(grant,plan).dispatcherAddition,
  newVersion:{Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{FunctionName:{Ref:'ScientificV2DispatcherFunction'},CodeSha256:code.sha256Base64}}};
}
