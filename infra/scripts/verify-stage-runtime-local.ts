/** Real DynamoDB Local persistence + mocked S3/ECS; NEVER accepts a remote endpoint. */
import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {DurableAdmission} from '../lib/durable-execution.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import type {CampaignEnvelopeV2} from '../lib/scientific-campaign-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {runScientificStageRuntimeV2} from '../lib/scientific-stage-runtime-v2.js';
async function main(){
 const endpoint=process.argv[2];assert.equal(process.argv.length,3);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const ddb=DynamoDBDocumentClient.from(raw),table='adaptive-rho-dev-control-metadata';
 try{
 await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
 const now=1800000000,clock=()=>now,id='v2-runtime-local',account='000000000000',hash='sha256:'+'a'.repeat(64);
 const envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
 stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:hash,taskDeadlineSeconds:60}])) as CampaignEnvelopeV2['stages'],stopGraceSeconds:30,overheadMicroUsd:1000,maximumMicroUsd:1000000};
 const store=new ScientificCampaignStoreV2(ddb,table,clock),executionArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:local`;
 await store.register(id,hash,envelope,{id:'synthetic',validUntilEpochSeconds:now+10000,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1},now+9000);
 await store.bindWorkflow(id,hash,executionArn);await new DurableAdmission(ddb).recordHeartbeat(now);
 const settings=Buffer.from('{}'),settingsHash=contentHash(settings);
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:id,configuration_hash:hash,dependencies:[],task_token:'local-private-fixture'});
 const plan:any={campaignId:id,configurationHash:hash,stage:'generation',attempt:'g0',executionArn,launchToken:'11111111-1111-4111-8111-111111111111',
 dispatch:{version:'14B.scientific-dispatch.2',cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,task_definition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-scientific-generation:1`,image_digest:hash,code_revision:'b'.repeat(40),deadline:now+60,
 settings:{key:`jobs/v2/generation/${id}/${hash.slice(7)}/settings/${settingsHash.slice(7)}`,sha256:settingsHash,version_id:'local-v1',bytes:settings.length}}};
 const config={region:async()=> 'us-east-1',maxAttempts:async()=>1};let describes=0,runs=0;
 const s3:any={config,send:async(c:any)=>{assert.equal(c.input.Key,plan.dispatch.settings.key);assert.equal(c.input.VersionId,'local-v1');return {VersionId:'local-v1',ContentLength:2,Body:Readable.from([settings])};}};
 const ecs:any={config,send:async(c:any)=>{if(c.constructor.name==='RunTaskCommand')runs++;assert.equal(c.constructor.name,'DescribeTaskDefinitionCommand');describes++;return {};}};
 const run=()=>runScientificStageRuntimeV2({ddb,s3,ecs},body,plan,{subnet:'subnet-12345678',securityGroup:'sg-12345678',capacityProvider:'FARGATE'},new AbortController().signal,clock);
 await assert.rejects(run(),/task definition unavailable/);
 const first=await store.inspect(id);assert.equal(first.state.attempts.length,1);assert.equal(first.state.attempts[0].taskArn,null);
 const bound=await store.inspectDispatch(body,'generation','g0');assert.deepEqual(bound.dispatch,plan.dispatch);
 await assert.rejects(run(),/existing stage attempt/);assert.equal(describes,1);assert.equal(runs,0);
 assert.equal((await store.inspect(id)).state.attempts.length,1);
 const capacity=(await ddb.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item;
 assert.equal(capacity?.active,1); // Uncertain attempt is not automatically refunded.
 await store.cancel(id);await assert.rejects(run());assert.equal(describes,1);assert.equal(runs,0);
 console.log(JSON.stringify({result:'PASS',realDynamoDbLocal:true,mockedS3AndEcs:true,persistedAttempts:1,taskDefinitionReads:describes,runTaskCalls:runs,duplicateBlocked:true,cancellationBlocked:true,automaticRefund:false}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e?.message);process.exitCode=1;});
