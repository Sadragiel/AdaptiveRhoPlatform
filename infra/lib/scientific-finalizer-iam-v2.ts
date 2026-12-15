import {scientificStagesV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';
import {validatorGrantKeyV2} from './scientific-validator-grant-key-v2.js';

/** Offline policy only. Grant writes intentionally excluded even though result
 * writes are needed. No deployed role is edited by calling this function. */
export function finalizerIamV2(account:string,campaign:string,configurationHash:string,validatorArn:string) {
 if(!/^[0-9]{12}$/.test(account)||!validatorArn.startsWith(`arn:aws:lambda:us-east-1:${account}:function:`)
  ||!/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$/.test(validatorArn))throw new Error('invalid finalizer IAM scope');
 const grant=validatorGrantKeyV2(campaign).pk,pk=`SCIENTIFIC_CAMPAIGN#${campaign}`;
 const table=`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`;
 const region={'aws:RequestedRegion':'us-east-1'};
 const condition=(keys:string[])=>({StringEquals:region,'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':keys},Null:{'dynamodb:LeadingKeys':'false'}});
 const readKeys=[pk,grant,`ADMISSION#${campaign}`,...scientificStagesV2.map(s=>`SCIENTIFIC_WORKER_CLAIM#${campaign}#${s}`)];
 return {Version:'2012-10-17',Statement:[
  {Sid:'ReadAndFenceScientificRecords',Effect:'Allow',Action:['dynamodb:GetItem','dynamodb:ConditionCheckItem'],Resource:table,Condition:condition(readKeys)},
  {Sid:'WriteScientificResultsOnly',Effect:'Allow',Action:['dynamodb:PutItem','dynamodb:UpdateItem'],Resource:table,Condition:condition([pk])},
  {Sid:'NeverRewritePrepaidGrant',Effect:'Deny',Action:['dynamodb:PutItem','dynamodb:UpdateItem','dynamodb:DeleteItem','dynamodb:BatchWriteItem'],Resource:table,
   Condition:{'ForAnyValue:StringEquals':{'dynamodb:LeadingKeys':[grant]}}},
  {Sid:'ReadVersionedScientificArtifacts',Effect:'Allow',Action:['s3:GetObjectVersion'],
   Resource:scientificStagesV2.map(s=>`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1/${scientificWorkKeyV2(campaign,configurationHash,s)}/*`)},
  {Sid:'ObserveStoppedWorkers',Effect:'Allow',Action:['ecs:DescribeTasks'],Resource:`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/*`,
   Condition:{StringEquals:{...region,'ecs:cluster':`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`}}},
  {Sid:'InvokePinnedValidator',Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:validatorArn,Condition:{StringEquals:region}},
  // Token-authorized API has no state-machine resource scoping. Deployment
  // approval must explicitly review this and the application token binding.
  {Sid:'ReturnBoundCallback',Effect:'Allow',Action:['states:SendTaskSuccess'],Resource:'*',Condition:{StringEquals:region}},
  {Sid:'WriteOwnLogs',Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],
   Resource:`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/scientific-v2/finalizer:log-stream:*`,Condition:{StringEquals:region}},
 ]};
}
