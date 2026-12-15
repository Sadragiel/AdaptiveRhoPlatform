/** Read-only comparison of the installed launch capsule with the durable parent
 * registration and deployed controller workflow. It performs no mutation. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {DescribeStateMachineCommand,SFNClient} from '@aws-sdk/client-sfn';
import {adaptiveParentRegistrationIdentityHash} from '../lib/adaptive-launch-coordinator.js';
import {bindAdaptiveLaunchCapsule} from '../lib/adaptive-launch-capsule.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

async function main(){
 const [capsulePath,account,campaign,version,projectionPath]=process.argv.slice(2);
 assert(capsulePath&&/^[0-9]{12}$/.test(account)&&/^v2-adaptive-e2e-[0-9]{14}$/.test(campaign)&&/^[1-9][0-9]*$/.test(version));
 const raw=await readFile(capsulePath,'utf8'),arn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-launch:${version}`,
  capsule=bindAdaptiveLaunchCapsule(raw,{invokedFunctionArn:arn,functionVersion:version}),e=capsule.envelope,
  db=DynamoDBDocumentClient.from(new DynamoDBClient({region:'us-east-1',maxAttempts:2})),sfn=new SFNClient({region:'us-east-1',maxAttempts:2});
 try{
  const row=(await db.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',Key:{pk:`SCIENTIFIC_CAMPAIGN#${campaign}`,sk:'STATE'},ConsistentRead:true}))).Item;
  assert(row?.canonical);const snapshot=JSON.parse(row.canonical),registrationHash=adaptiveParentRegistrationIdentityHash(snapshot.registration);
  const workflow=await sfn.send(new DescribeStateMachineCommand({stateMachineArn:e.controllerWorkflowArn}));assert(workflow.definition);
  const actualDefinition=JSON.parse(workflow.definition),workflowHash=contentHash(Buffer.from(JSON.stringify(actualDefinition))),
   projection=projectionPath?JSON.parse((await readFile(projectionPath,'utf8')).replaceAll('<ACCOUNT_ID>',account)):undefined,
   projectedDefinition=projection?.Resources?.AdaptiveControllerWorkflow?.Properties?.Definition,
   projectedHash=projectedDefinition?contentHash(Buffer.from(JSON.stringify(projectedDefinition))):undefined;
  console.log(JSON.stringify({status:'PASS_READONLY_COMPARISON',campaign,capsuleHash:contentHash(Buffer.from(raw)),
   invocation:{expectedArn:e.invokerArn,actualArn:arn,match:e.invokerArn===arn},
   parent:{expectedRegistrationIdentityHash:e.parentRegistrationIdentityHash,actualRegistrationIdentityHash:registrationHash,
    match:e.parentRegistrationIdentityHash===registrationHash,configurationMatch:snapshot.registration.configurationHash===e.configurationHash,
    reservedExpected:e.financial.parentReservedMicroUsd,reservedActual:snapshot.state.reservedMicroUsd,cancelledNow:snapshot.state.cancelled,revisionNow:row.revision},
   controller:{arn:e.controllerWorkflowArn,expectedHash:e.controllerWorkflowHash,actualHash:workflowHash,match:e.controllerWorkflowHash===workflowHash,
    projectedHash,projectedMatchesExpected:projectedHash===e.controllerWorkflowHash,liveSemanticallyMatchesProjection:projectedDefinition?assert.deepEqual(actualDefinition,projectedDefinition)===undefined:undefined,
    status:workflow.status,type:workflow.type},
   timing:{windowStart:e.budget.windowStart,deadline:e.specification.deadline,evidenceObservedAt:e.financial.observedAt,evidenceExpiresAt:e.financial.expiresAt}},null,2));
 }finally{db.destroy();sfn.destroy();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
