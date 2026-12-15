import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {LaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import type {LaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import type {ObserverRequestV2} from '../lib/scientific-observer-handler-v2.js';
export function launchFixtureV2(){
 const account='000000000000',campaignId='v2-launch-fixture',configurationHash='sha256:'+'a'.repeat(64);
 const plan:LaunchPlanV2={version:'14B.launch-plan.1',account,campaignId,configurationHash,network:{subnet:'subnet-12345678',securityGroup:'sg-12345678',capacityProvider:'FARGATE'},
 stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-scientific-${stage}:1`,imageDigest:configurationHash,codeRevision:'b'.repeat(40),workerSeconds:420,
 settings:Array.from({length:stage==='execution'?2:1},(_,i)=>{const bytes=Buffer.from(JSON.stringify({partition_index:i})),sha256=contentHash(bytes);return {key:`${scientificWorkKeyV2(campaignId,configurationHash,stage)}/settings/${sha256.slice(7)}`,version_id:'fixture-v1',sha256,bytes:bytes.length};})}])) as LaunchPlanV2['stages']};
 const bytes=Buffer.from(JSON.stringify(plan)),sha256=contentHash(bytes);
 const grant:LaunchAdmissionV2={campaignId,configurationHash,controllerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:1`,workflowArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`,
 plan:{key:`scientific-v2/launch-plans/${campaignId}/${sha256.slice(7)}.json`,version:'fixture-plan-v1',sha256,bytes:bytes.length},deadline:2000,rateExpiry:3000,rateId:'synthetic',microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25,otherServicesMicroUsd:10000,
 observerPlan:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:1`,workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:1`,memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25}};
 const request:ObserverRequestV2={body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:campaignId,configuration_hash:configurationHash,dependencies:[],task_token:'private-fixture'}),stage:'generation',executionArn:`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:test`,parentDeadline:1000,campaignDeadline:2000};
 return {plan,bytes,grant,request};
}
