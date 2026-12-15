/** Loopback DynamoDB only; all S3/ECS/SFN calls are mocks, never AWS. */
import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {launchFixtureV2} from '../test/scientific-launch-fixture-v2.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {DurableAdmission} from '../lib/durable-execution.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {dispatchObservedScientificStageV2} from '../lib/scientific-observed-dispatch-v2.js';
import {launchingDispatchPortsV2} from '../lib/scientific-launching-dispatcher-v2.js';
import {fundLaunchAdmissionV2,startScientificLaunchV2} from '../lib/scientific-launch-admission-v2.js';
import {scientificControllerRuntimeV2} from '../lib/scientific-controller-runtime-v2.js';
async function main(){
 const endpoint=process.argv[2];assert.equal(process.argv.length,3);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const ddb=DynamoDBDocumentClient.from(raw),table='adaptive-rho-dev-control-metadata';
 try{
 await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
 const f=launchFixtureV2(),clock=()=>100,signal=new AbortController().signal,store=new ScientificCampaignStoreV2(ddb,table,clock),a=f.plan.account;
 await store.register(f.plan.campaignId,f.plan.configurationHash,{version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
  stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:f.plan.configurationHash,taskDeadlineSeconds:420}])) as any,stopGraceSeconds:30,overheadMicroUsd:460000,maximumMicroUsd:1000000},
  {id:'SYNTHETIC',validUntilEpochSeconds:3000,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1},2000);
 const observer:any={functionArn:f.grant.controllerArn.replace('controller','observer'),workflowVersionArn:f.grant.workflowArn.replace('launch','observer'),memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25};
 await store.fundValidatorGrant(f.plan.campaignId,f.plan.configurationHash,{functionArn:`arn:aws:lambda:us-east-1:${a}:function:validator:1`,codeHash:f.plan.configurationHash,scopeHash:f.plan.configurationHash,memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:400000,
  finalizer:{functionArn:`arn:aws:lambda:us-east-1:${a}:function:finalizer:2`,memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,workerWindowSeconds:630,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}},
  {plan:observer,remainingServicesMicroUsd:200000});
 await fundLaunchAdmissionV2(ddb,store,f.grant,signal,clock);
 await store.bindWorkflow(f.plan.campaignId,f.plan.configurationHash,f.request.executionArn);
 await new DurableAdmission(ddb).recordHeartbeat(100);
 const config={region:async()=> 'us-east-1',maxAttempts:async()=>1};let starts=0,runs=0;const effects:string[]=[];
 let launchArn='',queued=0;const order:string[]=[];
 const sfn:any={config,send:async(c:any)=>{assert.equal(c.constructor.name,'StartExecutionCommand');starts++;const machine=c.input.stateMachineArn.split(':')[6];order.push(machine);const arn=`arn:aws:states:us-east-1:${a}:execution:${machine}:${c.input.name}`;if(machine.endsWith('-launch'))launchArn=arn;return {executionArn:arn};}};
 const sqs:any={config,send:async(c:any)=>{assert.equal(c.constructor.name,'SendMessageCommand');queued++;order.push('queue');return {MessageId:'mock-sent'};}};
 const pins={dispatcherArn:f.grant.controllerArn.replace('controller:1','dispatcher:2'),observer:{account:a,campaignId:f.plan.campaignId,configurationHash:f.plan.configurationHash,scopeHash:f.plan.configurationHash,pin:{functionArn:f.grant.controllerArn.replace('controller','validator'),codeHash:f.plan.configurationHash},observerPlan:observer,availableMicroUsd:200000}};
 const queues=Object.fromEntries(scientificStagesV2.map(s=>[s,`https://sqs.us-east-1.amazonaws.com/${a}/adaptive-rho-dev-scientific-v2-${s}`])) as any;
 const dispatch=()=>dispatchObservedScientificStageV2({...pins.observer,queues},{work:JSON.parse(f.request.body),executionArn:f.request.executionArn,enteredTime:new Date(100000).toISOString()},launchingDispatchPortsV2({ddb,sfn,sqs},store,pins,f.grant,clock),signal,clock);
 assert.deepEqual(await dispatch(),{dispatched:true});assert.deepEqual(order,['adaptive-rho-dev-scientific-observer','queue','adaptive-rho-dev-scientific-launch']);
 await assert.rejects(dispatch());await assert.rejects(startScientificLaunchV2({ddb,sfn},store,f.request,f.grant,signal,clock));assert.equal(starts,2);assert.equal(queued,1);
 const s3:any={config,send:async(c:any)=>{effects.push(c.constructor.name);assert.equal(c.constructor.name,'GetObjectCommand');const plan=c.input.Key===f.grant.plan.key;
  assert.equal(c.input.VersionId,plan?f.grant.plan.version:'fixture-v1');return {VersionId:c.input.VersionId,ContentLength:plan?f.bytes.length:21,Body:Readable.from([plan?f.bytes:Buffer.from('{"partition_index":0}')])};}};
 const cluster=`arn:aws:ecs:us-east-1:${a}:cluster/adaptive-rho-dev-execution`,taskArn=cluster.replace(':cluster/',':task/')+'/'+ 'f'.repeat(32);let tags:any,token:string;
 const ecs:any={config,send:async(c:any)=>{effects.push(c.constructor.name);
  if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:f.plan.stages.generation.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',networkMode:'awsvpc',requiresCompatibilities:['FARGATE'],runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},taskRoleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-scientific-generation-v2`,volumes:[{name:'scientific-scratch'}],containerDefinitions:[{name:'worker',essential:true,readonlyRootFilesystem:true,user:'65532:65532',image:`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${f.plan.configurationHash}`,command:['--scientific-v2'],mountPoints:[{sourceVolume:'scientific-scratch',containerPath:'/tmp',readOnly:false}]}]}};
  if(c.constructor.name==='RunTaskCommand'){runs++;tags=c.input.tags;token=c.input.startedBy;assert(!JSON.stringify(c.input).includes('private-fixture'));return {tasks:[{taskArn}]};}
  assert.equal(c.constructor.name,'DescribeTasksCommand');return {tasks:[{taskArn,clusterArn:cluster,taskDefinitionArn:f.plan.stages.generation.taskDefinition,startedBy:token,tags}]};
 }};
 const event={request:f.request,operation:'launch',index:0,launchExecutionArn:launchArn};
 assert.deepEqual(await scientificControllerRuntimeV2({ddb,s3,ecs},f.grant,event,signal,clock),{status:'LAUNCHED'});
 assert.equal(runs,1);const snap=await store.inspect(f.plan.campaignId);assert.equal(snap.state.attempts[0].taskArn,taskArn);
 const count=effects.length;await assert.rejects(scientificControllerRuntimeV2({ddb,s3,ecs},f.grant,event,signal,clock));assert.equal(effects.length,count);assert.equal(runs,1);
 await assert.rejects(scientificControllerRuntimeV2({ddb,s3,ecs},f.grant,{...event,index:1},signal,clock));assert.equal(effects.length,count);
 await store.cancel(f.plan.campaignId);await assert.rejects(scientificControllerRuntimeV2({ddb,s3,ecs},f.grant,event,signal,clock));assert.equal(runs,1);
 const capacity=(await ddb.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item;
 assert.equal(capacity?.active,1);
 console.log(JSON.stringify({result:'PASS',realDynamoDbLocal:true,mockedS3EcsSfnSqs:true,observerPlusLaunchStarts:starts,queued,runTaskCalls:runs,concreteDispatcher:true,durableAttachment:true,duplicateStartBlocked:true,duplicateControllerBlocked:true,cancellationBlocked:true,noAutomaticRefund:true}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e?.message);process.exitCode=1;});
