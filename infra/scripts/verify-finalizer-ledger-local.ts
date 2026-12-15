import assert from 'node:assert/strict';
import {CreateTableCommand,DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {dispatchFinalizerV2} from '../lib/scientific-finalizer-dispatch-v2.js';
import {receiveFinalizerV2} from '../lib/scientific-finalizer-recipient-v2.js';
import {encodeFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import type {CampaignEnvelopeV2} from '../lib/scientific-campaign-v2.js';
import type {ValidatorBudgetV2} from '../lib/scientific-validator-budget-v2.js';

// Requires a new disposable in-memory local service. No AWS endpoint accepted.
async function main() {
const endpoint=process.argv[2];assert.equal(process.argv.length,3);
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,
 credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},
 requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
const doc=DynamoDBDocumentClient.from(raw),table='finalizer-local';
try {
 await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',
  KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],
  AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
 const now=1800000000,deadline=now+900,hash='sha256:'+'a'.repeat(64),campaignId='v2-finalizer-local';
 const envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,
  maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,overheadMicroUsd:50000,maximumMicroUsd:1000000,
  stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:hash,taskDeadlineSeconds:360}])) as CampaignEnvelopeV2['stages']};
 const plan:ValidatorBudgetV2={functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:hash,scopeHash:hash,
  memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,rateId:'synthetic',rateValidUntil:deadline+1,
  microUsdPerGiBSecond:20,microUsdPerRequest:1,otherOverheadMicroUsd:1000,
  finalizer:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',memoryMiB:512,timeoutSeconds:120,
   billedInitAllowanceSeconds:30,maxInvocations:12,workerWindowSeconds:450,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}};
 const store=new ScientificCampaignStoreV2(doc,table,()=>now);
 await store.register(campaignId,hash,envelope,{id:'synthetic',validUntilEpochSeconds:deadline+1,
  cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1},deadline);
 const grantHash=await store.fundValidatorGrant(campaignId,hash,plan);
 await assert.rejects(store.fundValidatorGrant(campaignId,hash,plan));
 const scope={campaignId,configurationHash:hash,grantHash,functionArn:plan.finalizer.functionArn};
 const proposed={stage:'generation' as const,experiment_id:campaignId,configuration_hash:hash,
  key:scientificWorkKeyV2(campaignId,hash,'generation')+'/manifest.json',version_id:'one',sha256:hash};
 const payload=(mode:'initial'|'resume')=>encodeFinalizerRequestV2({schema_version:'2.0.0',stage:'generation',mode,
  body:JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:campaignId,configuration_hash:hash,dependencies:[],task_token:'local-only'}),
  proposed,executionArn:'arn:aws:states:us-east-1:000000000000:execution:workflow:run',validatorDeadline:now+100,deadline});
 const signal=new AbortController().signal;let sends=0,runs=0;
 const dispatch=(mode:'initial'|'resume')=>dispatchFinalizerV2(doc,table,{...scope,stage:'generation',mode,payload:payload(mode),deadline},
  async()=>{sends++;},signal,()=>now);
 const receive=(mode:'initial'|'resume')=>receiveFinalizerV2(doc,table,scope,payload(mode),scope.functionArn,async()=>{runs++;},signal,()=>now);
 await assert.rejects(dispatch('resume'));await assert.rejects(receive('initial'));
 await dispatch('initial');await receive('initial');
 await assert.rejects(dispatch('initial'));await assert.rejects(receive('initial'));
 await dispatch('resume');await receive('resume');
 await assert.rejects(dispatch('resume'));await assert.rejects(receive('resume'));
 assert.equal(sends,2);assert.equal(runs,2);
 const saved=(await doc.send(new GetCommand({TableName:table,Key:{pk:`SCIENTIFIC_CAMPAIGN#${campaignId}`,sk:'FINALIZER_DISPATCH#generation#initial'},ConsistentRead:true}))).Item;
 assert.equal(saved?.recipient_claimed,true);assert.ok(!JSON.stringify(saved).includes('local-only'));
 console.log('PASS local DynamoDB: funding, initial/resume reservations, recipient single-use, no token persistence');
} finally {raw.destroy();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
