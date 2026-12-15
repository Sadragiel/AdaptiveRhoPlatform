import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveRegistryProfile,type AdaptiveRegistryProfile} from './adaptive-registered-hosts.js';
import {adaptiveDpIam} from './adaptive-dp-iam.js';
import {parseAdaptiveLaunchReference} from './adaptive-launch-host.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
export interface AdaptiveOperationalIamInput {profile:AdaptiveRegistryProfile;configurationHash:string;month:string;controllerWorkflowArn:string;launchReference:string;workerAssemblySha256?:string}

/** The SDK request names a version. Step Functions authorizes it against
 * the base state machine ARN and supplies the version as IAM context. */
export function adaptiveControllerAccessStatement(account:string,versionArn:string){
 const match=/^(arn:aws:states:us-east-1:([0-9]{12}):stateMachine:adaptive-rho-dev-adaptive-controller):([1-9][0-9]{0,8})$/.exec(versionArn);
 assert(match&&match[2]===account&&!/[\r\n]/.test(versionArn),'invalid pinned adaptive controller ARN');
 return {Sid:'InspectAndStartPinnedController',Effect:'Allow',
  Action:['states:DescribeStateMachine','states:StartExecution'],Resource:match[1],Condition:{
   StringEquals:{'aws:RequestedRegion':'us-east-1'},
   'ForAnyValue:StringEquals':{'states:StateMachineQualifier':[match[3]]},
   Null:{'states:StateMachineQualifier':'false'},
  }};
}
/** DRAFT capability bundle, not a deployment entry point. New role policies
 * exclude logs (preserve their existing logs-only statements). Every invocation
 * and registry grant still needs separately reviewed cutover/run authority.
 * DynamoDB LeadingKeys does NOT scope sort keys; the application fences those. */
export function adaptiveOperationalIam(i:AdaptiveOperationalIamInput){
 assert.deepEqual(Object.keys(i).sort(),['configurationHash','controllerWorkflowArn','launchReference','month','profile',
  ...(i.workerAssemblySha256===undefined?[]:['workerAssemblySha256'])]);
 if(i.workerAssemblySha256!==undefined){
  assert.equal(i.workerAssemblySha256.length,71);
  assert.match(i.workerAssemblySha256,/^sha256:[a-f0-9]{64}$/);
 }
 const p=parseAdaptiveRegistryProfile(JSON.stringify(i.profile),hash(i.profile)),a=p.runtime.cluster.split(':')[4],c=p.adaptiveCampaign,parent=p.parentCampaign,
  arn=`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`,ref=parseAdaptiveLaunchReference(i.launchReference);
 assert.equal(p.executionEnvironment,'aws');assert(/^sha256:[a-f0-9]{64}$/.test(i.configurationHash)&&i.configurationHash.length===71);
 assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(i.month)&&i.month.length===7);
 const controllerAccess=adaptiveControllerAccessStatement(a,i.controllerWorkflowArn);
 assert.equal(ref.key,`adaptive-launch/${parent}/${ref.sha256.slice(7)}.json`);
 const table=`arn:aws:dynamodb:us-east-1:${a}:table/adaptive-rho-dev-control-metadata`,bucket=`arn:aws:s3:::${p.runtime.bucket}/`,
  region={'aws:RequestedRegion':'us-east-1'},condition={StringEquals:region},pk=`SCIENTIFIC_CAMPAIGN#${parent}`,ak=`ADAPTIVE_CAMPAIGN#${c}`,
  inbox=`ADAPTIVE_INBOX#${c}#*`,receipts=`ADAPTIVE_ACCEPTANCE#${c}#*`,task=`arn:aws:ecs:us-east-1:${a}:task/adaptive-rho-dev-execution/*`,
  cfg=`adaptive/${c}/configuration/*`,stages=['generation','evaluation','training','selection','execution','reduction'],
  jobs=(names:string[])=>names.map(s=>`jobs/v2/${s}/${parent}/${i.configurationHash.slice(7)}/*`),
  statement=(Sid:string,Action:string[],Resource:string|string[],Condition:any=condition)=>({Sid,Effect:'Allow',Action,Resource,Condition}),
  db=(sid:string,actions:string[],keys:string[])=>statement(sid,actions.map(s=>'dynamodb:'+s),table,{StringEquals:region,Null:{'dynamodb:LeadingKeys':'false'},'ForAllValues:StringLike':{'dynamodb:LeadingKeys':keys}}),
  s3=(sid:string,actions:string[],keys:string[])=>statement(sid,actions.map(s=>'s3:'+s),keys.map(k=>bucket+k)),
  read=(keys:string[])=>db('ReadAndFenceBoundRows',['GetItem','ConditionCheckItem'],keys),
  transaction=(keys:string[])=>statement('AdmitBoundAdaptiveChildTransaction',['dynamodb:PutItem','dynamodb:UpdateItem'],table,
   {StringEquals:{...region,'dynamodb:EnclosingOperation':'TransactWriteItems'},Null:{'dynamodb:LeadingKeys':'false'},
    'ForAllValues:StringLike':{'dynamodb:LeadingKeys':keys}}),
  describe=statement('ObserveClusterTasks',['ecs:DescribeTasks'],task,{StringEquals:{...region,'ecs:cluster':p.runtime.cluster}}),
  list=statement('DiscoverClusterTasks',['ecs:ListTasks'],'*',{StringEquals:{...region,'ecs:cluster':p.runtime.cluster}}),
  doc=(Statement:any[])=>({Version:'2012-10-17',Statement}),
  controller=doc([read([pk,ak,inbox,receipts,'WATCHDOG','EXECUTION_GLOBAL']),db('WriteAdaptiveStateAndReceipts',['PutItem','UpdateItem'],[ak,receipts]),
   db('AccountForSharedCapacity',['UpdateItem'],['EXECUTION_GLOBAL']),s3('ReadBoundAdaptiveObjects',['GetObject','GetObjectVersion'],[`adaptive/${c}/*`]),
   s3('PublishEpochInputs',['PutObject'],[`adaptive/${c}/*/inputs/*`]),describe,list,
   statement('ReadTaskDefinition',['ecs:DescribeTaskDefinition'],'*'),
   statement('StartPinnedAdaptiveTask',['ecs:RunTask'],p.runtime.taskDefinition,{StringEquals:{...region,'ecs:cluster':p.runtime.cluster,'aws:RequestTag/AdaptiveCampaignId':c}}),
   statement('TagOnlyNewAdaptiveTask',['ecs:TagResource'],task,{StringEquals:{...region,'ecs:CreateAction':'RunTask','aws:RequestTag/AdaptiveCampaignId':c}}),
   statement('StopOwnAdaptiveTasks',['ecs:StopTask'],task,{StringEquals:{...region,'ecs:cluster':p.runtime.cluster,'aws:ResourceTag/AdaptiveCampaignId':c}}),
   statement('PassOnlyAdaptiveTaskRoles',['iam:PassRole'],[p.runtime.taskRole,p.runtime.executionRole],{StringEquals:{'iam:PassedToService':'ecs-tasks.amazonaws.com'}})]),
  gateway=doc([read([pk,ak,'WATCHDOG',inbox]),db('WriteAuthenticatedInbox',['PutItem','UpdateItem'],[inbox]),s3('ReadRuntimeRegistry',['GetObjectVersion'],[cfg]),describe]),
  completion=doc([read([pk,ak,receipts,`ADMISSION#${parent}`]),db('WriteParentCompletionOnly',['PutItem','UpdateItem'],[pk]),
   statement('CompleteBoundAdaptivePairTransaction',['dynamodb:PutItem'],table,{
    StringEquals:{...region,'dynamodb:EnclosingOperation':'TransactWriteItems'},Null:{'dynamodb:LeadingKeys':'false'},
    'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':[pk,ak,`ADMISSION#${parent}`]}}),
   s3('ReadBoundScienceAndAdaptiveResults',['GetObject','GetObjectVersion'],[`adaptive/${c}/*`,...jobs(stages)]),
   s3('PublishExecutionReductionPair',['PutObject'],jobs(['execution','reduction'])),describe,
   // Token-based API has no resource-level ARN restriction. Explicitly reviewed
   // capability; never give it to workers/controller/gateway/watchdog/launch.
   statement('ReturnBoundParentCallback',['states:SendTaskSuccess'],'*')]),
  launch=doc([read([pk,ak,`ADMISSION#${parent}`,`ADMISSION#${c}`,'WATCHDOG','EXECUTION_GLOBAL',`MONTH#${i.month}`]),
   transaction([pk,ak,`ADMISSION#${parent}`,`ADMISSION#${c}`,`MONTH#${i.month}`]),
   db('RegisterAndArmOneAdaptiveChild',['PutItem','UpdateItem'],[pk,ak,`ADMISSION#${c}`]),db('ReserveApprovedMonth',['UpdateItem'],[`MONTH#${i.month}`]),
   s3('ReadFrozenAncestorsAndRegistry',['GetObject','GetObjectVersion'],[cfg,...jobs(stages.slice(0,4))]),
   statement('ReadPinnedLaunchCapsule',['s3:GetObjectVersion'],bucket+ref.key,{StringEquals:{...region,'s3:VersionId':ref.version}}),
   s3('PublishBoundRuntimeRegistry',['PutObject'],[cfg]),
   controllerAccess]),
  worker=doc([s3('ReadOnlyBoundWorkerInputsAndOwnResults',['GetObjectVersion'],[`adaptive/${c}/*/inputs/*`,`adaptive/${c}/*/results/*`]),
   s3('PublishBoundWorkerResults',['PutObject'],[`adaptive/${c}/*/results/*`]),
   adaptiveDpIam(a,c,p.runtime.codeRevision,(i.workerAssemblySha256??p.runtime.workerDllSha256).slice(7)),
   statement('UseIamGatewayUrl',['lambda:InvokeFunctionUrl'],arn,{StringEquals:{...region,'lambda:FunctionUrlAuthType':'AWS_IAM'}}),
   statement('InvokeOnlyViaGatewayUrl',['lambda:InvokeFunction'],arn,{StringEquals:region,Bool:{'lambda:InvokedViaFunctionUrl':'true'}})]),
  watchdogAdditional=doc([read([pk,ak,'WATCHDOG','EXECUTION_GLOBAL']),db('ReconcileAdaptiveSession',['PutItem','UpdateItem'],[ak]),
   s3('ReadRuntimeRegistry',['GetObjectVersion'],[cfg])]);
 return {controller,gateway,completion,launch,worker,watchdogAdditional,
  caveats:['Watchdog requires separately hash-verified legacy cleanup policies, including table Scan; these additions are NOT its full policy.',
   'LeadingKeys restricts partition keys, not sort keys; runtime validation protects grant/result distinctions within a partition.',
   'The shared worker role is campaign-scoped, not task-token-scoped; immutable artifacts and authenticated gateway validate attempts.',
   'SendTaskSuccess requires Resource:* and must remain solely in the trusted completion host.',
   'No budget limits, worker count, subnets or monetary bounds are enforced by this IAM document alone.'],launchAuthorized:false};
}
