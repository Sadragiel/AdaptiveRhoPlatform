import {parseDispatcherPinsV2,type DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';
import {scientificVersionStartStatementV2} from './scientific-start-policy-v2.js';
import {scientificCompletionPinsV2} from './scientific-completion-pins-v2.js';

/** Local policy proposals, not attached policies or permission to deploy.
 * Separate grant partitions are read/condition-only. Runtime writes are confined
 * to the campaign partition (IAM LeadingKeys does not restrict its sort keys).
 */
export function scientificObservationPoliciesV2(input:DispatcherPinsV2) {
 const p=parseDispatcherPinsV2(JSON.stringify(input)),s=p.observer,a=s.account;
 const region={StringEquals:{'aws:RequestedRegion':'us-east-1'}};
 const table=`arn:aws:dynamodb:us-east-1:${a}:table/adaptive-rho-dev-control-metadata`;
 const campaign=`SCIENTIFIC_CAMPAIGN#${s.campaignId}`;
 const grants=[`SCIENTIFIC_OBSERVER_GRANT#${s.campaignId}`,`SCIENTIFIC_VALIDATOR_GRANT#${s.campaignId}`];
 const statement=(Action:string[],Resource:string|string[],Condition:any=region)=>({Effect:'Allow',Action,Resource,Condition});
 const keys=(values:string[])=>({...region,'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':values},Null:{'dynamodb:LeadingKeys':'false'}});
 const common=[statement(['dynamodb:GetItem','dynamodb:ConditionCheckItem'],table,keys([campaign,...grants])),
  statement(['dynamodb:PutItem'],table,keys([campaign]))];
 const logs=(name:string)=>statement(['logs:CreateLogStream','logs:PutLogEvents'],`arn:aws:logs:us-east-1:${a}:log-group:/aws/lambda/${name}:log-stream:*`);
 const policy=(Statement:any[])=>({Version:'2012-10-17',Statement});
 return {
  dispatcher:policy([...common,logs('adaptive-rho-dev-scientific-dispatcher'),
   scientificVersionStartStatementV2(s.observerPlan.workflowVersionArn),
   statement(['sqs:SendMessage'],scientificStagesV2.map(stage=>`arn:aws:sqs:us-east-1:${a}:adaptive-rho-dev-scientific-v2-${stage}`))]),
  observer:policy([...common,logs('adaptive-rho-dev-scientific-observer'),
   scientificVersionStartStatementV2(scientificCompletionPinsV2(a,s.completion).companionVersionArn),
   statement(['ecs:DescribeTasks'],`arn:aws:ecs:us-east-1:${a}:task/adaptive-rho-dev-execution/*`),
   statement(['s3:GetObject','s3:GetObjectVersion'],scientificStagesV2.map(stage=>
    `arn:aws:s3:::adaptive-rho-dev-artifacts-${a}-us-east-1/${scientificWorkKeyV2(s.campaignId,s.configurationHash,stage)}/manifest.json`))]),
  observerWorkflow:policy([statement(['lambda:InvokeFunction'],s.observerPlan.functionArn)]),
  // Separate proposal only: do not modify the existing parent role automatically.
  parentDispatcherInvoke:policy([statement(['lambda:InvokeFunction'],p.dispatcherArn)])
 };
}

/** Explicit qualified-path repair for DynamoDB's aggregate LeadingKeys context
 * on multi-item TransactWriteItems. Historical policy bytes remain available
 * through scientificObservationPoliciesV2 and are never silently reinterpreted. */
export function repairedScientificObservationPoliciesV2(input:DispatcherPinsV2) {
 const p=parseDispatcherPinsV2(JSON.stringify(input)),base=scientificObservationPoliciesV2(p),s=p.observer,a=s.account;
 const table=`arn:aws:dynamodb:us-east-1:${a}:table/adaptive-rho-dev-control-metadata`,campaign=`SCIENTIFIC_CAMPAIGN#${s.campaignId}`,
  observer=`SCIENTIFIC_OBSERVER_GRANT#${s.campaignId}`,validator=`SCIENTIFIC_VALIDATOR_GRANT#${s.campaignId}`;
 const transaction=(Sid:string,values:string[])=>({Sid,Effect:'Allow',Action:['dynamodb:PutItem'],Resource:table,Condition:{
  StringEquals:{'aws:RequestedRegion':'us-east-1','dynamodb:EnclosingOperation':'TransactWriteItems'},
  'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':values},Null:{'dynamodb:LeadingKeys':'false'}}});
 const append=(document:any,statement:any)=>{if(document.Statement.some((row:any)=>row.Sid===statement.Sid))throw Error('duplicate scientific transaction repair');
  return {...document,Statement:[...document.Statement,statement]};};
 return {...base,
  dispatcher:append(base.dispatcher,transaction('AdmitBoundObserverStartTransaction',[campaign,observer,validator])),
  observer:append(base.observer,transaction('AdmitBoundFinalizerCompanionTransaction',[campaign,validator]))};
}

/** Only NEW roles/log groups. Lambda/version publication and workflow wiring
 * follow separately after immutable ZIP/version review; no guessed live version.
 */
export function scientificObservationFoundationV2(input:DispatcherPinsV2) {
 const p=parseDispatcherPinsV2(JSON.stringify(input)),policies=scientificObservationPoliciesV2(p),a=p.observer.account;
 const role=(name:string,policy:any)=>({Type:'AWS::IAM::Role',Properties:{RoleName:name,
  AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
  Policies:[{PolicyName:'ScopedScientificObservation',PolicyDocument:policy}]}});
 const log=(name:string)=>({Type:'AWS::Logs::LogGroup',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
  Properties:{LogGroupName:`/aws/lambda/${name}`,RetentionInDays:14}});
 return {
  ScientificV2ObserverRole:role('adaptive-rho-dev-scientific-observer',policies.observer),
  ScientificV2DispatcherRole:role('adaptive-rho-dev-scientific-dispatcher',policies.dispatcher),
  ScientificV2ObserverLogs:log('adaptive-rho-dev-scientific-observer'),
  ScientificV2DispatcherLogs:log('adaptive-rho-dev-scientific-dispatcher'),
  ScientificV2ObserverWorkflowRole:{Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-observer-workflow',
   AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'states.amazonaws.com'},Action:'sts:AssumeRole',
    Condition:{StringEquals:{'aws:SourceAccount':a},ArnEquals:{'aws:SourceArn':p.observer.observerPlan.workflowVersionArn.replace(/:[0-9]+$/,'')}}}]},
   Policies:[{PolicyName:'InvokePinnedObserver',PolicyDocument:policies.observerWorkflow}]}}
 };
}
