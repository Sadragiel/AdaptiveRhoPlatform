/** LOCAL full prepare -> fund-disarmed -> register -> health -> activate -> start.
 * Real C# and DynamoDB, synthetic AWS transport/storage/financial evidence only. */
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,PutCommand,ScanCommand} from '@aws-sdk/lib-dynamodb';
import {launchFixture} from '../test/fixtures/adaptive-launch.js';
import {boundAdaptiveLaunch} from '../lib/adaptive-launch-coordinator.js';
import {AdaptiveRuntimeRegistry} from '../lib/adaptive-runtime-registry.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {encode,hash,digest,signal} from '../test/fixtures/adaptive-admission.js';
async function main(){
 assert.equal(process.argv.length,3);const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const t=await launchFixture(),root=resolve('..'),out=join(root,'artifacts/step14b','adaptive-launch-local-'+Date.now()),prefix='adaptive-launch-'+Date.now();await mkdir(out);
 const raw=new DynamoDBClient({region:'us-east-1',endpoint,maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}}),db=DynamoDBDocumentClient.from(raw);
 const get=async(table:string,pk:string,sk:string)=>(await db.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}))).Item;
 const scan=async(table:string)=>(await db.send(new ScanCommand({TableName:table,ConsistentRead:true}))).Items!;
 const seed=async(suffix:string)=>{const table=prefix+'-'+suffix;await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],
  AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));for(const Item of t.a.rows)await db.send(new PutCommand({TableName:table,Item,ConditionExpression:'attribute_not_exists(pk)'}));return table;};
 const clients=(table:string)=>{const parent=new ScientificCampaignStoreV2(db,table,()=>t.f.effects.now);return {...t.ports,db,table,
  parent:{campaign:parent,completed:parent.completed.bind(parent),read:t.ports.parent.read},registry:new AdaptiveRuntimeRegistry(db,table,t.f.objectPort),
  sleep:async(ms:number,s:AbortSignal)=>{s.throwIfAborted();t.f.effects.now+=ms/1000;const grant=await get(table,t.a.ak,'GRANT');await db.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:t.f.effects.now,
   adaptive_last_success:t.f.effects.now,adaptive_version:'14B.adaptive-watchdog.1',adaptive_scope_hash:grant!.watchdog_scope_hash}}));}};};
 try{
  const table=await seed('complete'),ports=clients(table),before=await scan(table),handler=boundAdaptiveLaunch(encode(t.envelope),hash(t.envelope),ports,()=>t.f.effects.now);
  const result=await handler(t.event,t.context,signal);assert.equal(t.f.effects.sends,1);
  const after=await scan(table);assert.equal((await get(table,t.a.ak,'GRANT'))!.adaptive_launch_enabled,true);
  assert.equal((await get(table,'MONTH#1970-01','EXECUTION_RESERVATIONS'))!.reserved_micro_usd,t.a.review.parentReservedMicroUsd+100000);
  assert.deepEqual(await get(table,t.a.pk,'STATE'),before.find(r=>r.pk===t.a.pk&&r.sk==='STATE'));
  assert.equal((await get(table,'EXECUTION_GLOBAL','CAPACITY'))!.active,0);assert.ok(!encode(after).includes(t.f.token));
  await assert.rejects(()=>handler(t.event,t.context,signal));assert.equal(t.f.effects.sends,1);assert.deepEqual(await scan(table),after);
  const cancelled=await seed('cancelled'),cp=clients(cancelled);cp.sleep=async(_ms,s)=>{s.throwIfAborted();await cp.parent.campaign.inspect(t.a.binding.parentCampaign);
   await new ScientificCampaignStoreV2(db,cancelled,()=>t.f.effects.now).cancel(t.a.binding.parentCampaign);throw Error('parent cancelled while waiting');};
  await assert.rejects(()=>boundAdaptiveLaunch(encode(t.envelope),hash(t.envelope),cp,()=>t.f.effects.now)(t.event,t.context,signal));
  assert.equal((await get(cancelled,t.a.ak,'GRANT'))!.adaptive_launch_enabled,false);assert.equal(t.f.effects.sends,1);
  const sources:Record<string,string>={};for(const file of ['infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-controller-start.ts','infra/lib/adaptive-scientific-admission.ts',
   'infra/lib/adaptive-runtime-registry.ts','infra/lib/adaptive-admission-budget.ts','infra/lib/adaptive-worker-limits.ts','infra/scripts/verify-adaptive-launch-local.ts'])sources[file]=digest(await readFile(join(root,file),'utf8'));
  const verification={status:'PASS_LOCAL_ADAPTIVE_LAUNCH_COORDINATOR',awsCalls:0,actualDynamoDb:true,actualCSharp:true,startSends:1,repeatSends:0,parentCancelLeavesDisarmed:true,
   additionalReservedMicroUsd:100000,parentUnchanged:true,globalCapacityUnchanged:true,bearerTokenPersisted:false,synthetic:['financial-verifier','money','time','S3','accepted-upstream','DescribeStateMachine','StartExecution'],
   realLaunchAuthorized:false,billingVerified:false,envelopeHash:hash(t.envelope),sources,controllerPins:t.a.f.pins};
  for(const[name,value]of Object.entries({verification,before,after,envelope:t.envelope,result}))await writeFile(join(out,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});
  console.log(JSON.stringify({out,...verification}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
