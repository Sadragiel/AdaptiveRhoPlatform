import {finalizerCompanionDefinitionV2,type FinalizerCompanionScopeV2} from './scientific-finalizer-companion-v2.js';

export function scientificCompanionRolePolicyV2(account:string,scope:FinalizerCompanionScopeV2){
 if(!/^[0-9]{12}$/.test(account)||
  !new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:[1-9][0-9]*$`).test(scope.functionArn))
  throw Error('companion requires a qualified finalizer version');
 if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(scope.campaignId))throw Error('invalid companion campaign');
 const table=`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`;
 const condition=(keys:string[])=>({StringEquals:{'aws:RequestedRegion':'us-east-1'},'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':keys},Null:{'dynamodb:LeadingKeys':'false'}});
 const campaign=`SCIENTIFIC_CAMPAIGN#${scope.campaignId}`,grant=`SCIENTIFIC_VALIDATOR_GRANT#${scope.campaignId}`;
 return {PolicyName:'ReserveAndInvokePinnedFinalizer',PolicyDocument:{Version:'2012-10-17',Statement:[
  {Effect:'Allow',Action:'dynamodb:ConditionCheckItem',Resource:table,Condition:condition([campaign,grant])},
  {Effect:'Allow',Action:'dynamodb:PutItem',Resource:table,Condition:condition([campaign])},
  {Effect:'Allow',Action:'lambda:InvokeFunction',Resource:scope.functionArn,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}
 ]}};
}

/** Offline only. No trigger/start permissions. Caller must review deployment,
 * execution-history access and prepaid cost before any live execution. */
export function scientificCompanionResourcesV2(account:string,scope:FinalizerCompanionScopeV2){
 if(!/^[0-9]{12}$/.test(account)||scope.functionArn!==`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:2`)
  throw Error('companion requires verified finalizer version2');
 const definition=finalizerCompanionDefinitionV2(scope),name='adaptive-rho-dev-scientific-finalizer-companion';
 return {
  ScientificV2FinalizerCompanionRole:{Type:'AWS::IAM::Role',Properties:{RoleName:name,
   AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'states.amazonaws.com'},Action:'sts:AssumeRole',Condition:{StringEquals:{'aws:SourceAccount':account},ArnEquals:{'aws:SourceArn':`arn:aws:states:us-east-1:${account}:stateMachine:${name}`}}}]},
   Policies:[scientificCompanionRolePolicyV2(account,scope)]}},
  ScientificV2FinalizerCompanion:{Type:'AWS::StepFunctions::StateMachine',Properties:{StateMachineName:name,StateMachineType:'STANDARD',
   RoleArn:{'Fn::GetAtt':['ScientificV2FinalizerCompanionRole','Arn']},Definition:definition,
   LoggingConfiguration:{Level:'OFF',IncludeExecutionData:false},TracingConfiguration:{Enabled:false}}},
  ScientificV2FinalizerCompanionVersion:{Type:'AWS::StepFunctions::StateMachineVersion',Properties:{
   StateMachineArn:{Ref:'ScientificV2FinalizerCompanion'},StateMachineRevisionId:{'Fn::GetAtt':['ScientificV2FinalizerCompanion','StateMachineRevisionId']}}}
 };
}
export function addScientificCompanionV2(template:Record<string,any>,account:string,scope:FinalizerCompanionScopeV2){
 if(!template.Resources||typeof template.Resources!=='object'||Array.isArray(template.Resources))throw Error('invalid companion baseline');
 const additions=scientificCompanionResourcesV2(account,scope),next=structuredClone(template);
 for(const [id,value] of Object.entries(additions)){if(Object.hasOwn(next.Resources,id))throw Error('companion already exists');next.Resources[id]=value;}
 return next;
}
