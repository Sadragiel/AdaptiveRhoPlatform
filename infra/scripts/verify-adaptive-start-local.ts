/** LOCAL: actual DynamoDB/C# against synthetic accepted/funded fixture state.
 * StartExecution/Describe transport, money, approval, rates and clock are fake.
 * No AWS, real workflow/Fargate, experiment or account funding. */
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand,ScanCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {startFixture} from '../test/fixtures/adaptive-start.js';
import {encode,digest,hash,signal} from '../test/fixtures/adaptive-admission.js';
import {AdaptiveRuntimeRegistry} from '../lib/adaptive-runtime-registry.js';
import {AdaptiveControllerStartStore,startAdaptiveControllerOnce} from '../lib/adaptive-controller-start.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
async function main(){
 assert.equal(process.argv.length,3);const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const f=await startFixture(),root=resolve('..'),out=join(root,'artifacts/step14b','adaptive-start-local-'+Date.now()),prefix='adaptive-start-'+Date.now();await mkdir(out);
 const raw=new DynamoDBClient({region:'us-east-1',endpoint,maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}}),
  db=DynamoDBDocumentClient.from(raw),seed=[...f.rows.values()],now=()=>f.effects.now;
 const get=async(t:string,pk:string,sk:string)=>(await db.send(new GetCommand({TableName:t,Key:{pk,sk},ConsistentRead:true}))).Item;
 const scan=async(t:string)=>(await db.send(new ScanCommand({TableName:t,ConsistentRead:true}))).Items!;
 const clone=async(suffix:string)=>{const table=prefix+'-'+suffix;await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',
  KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  for(const Item of seed)await db.send(new PutCommand({TableName:table,Item,ConditionExpression:'attribute_not_exists(pk)'}));return table;};
 const parent=(t:string)=>new ScientificCampaignStoreV2(db,t,now),store=(t:string,c=db)=>new AdaptiveControllerStartStore(c,t,f.f.binding.parentCampaign,encode(f.review),hash(f.review),
  new AdaptiveRuntimeRegistry(c,t,f.objectPort),{parent:parent(t),sessions:new AdaptiveSessionStore(c,t,f.f.f.processor,f.f.binding.grantHash,now)},now);
 try{
  const race=await clone('race'),before=await scan(race);let sends=0;
  const transport={...f.transport,start:async(request:any)=>{sends++;assert.equal(JSON.parse(request.input).work.task_token,f.token);return {executionArn:f.loaded.controller.executionArn};}};
  const run=(t:string,c=db,port=transport)=>startAdaptiveControllerOnce(store(t,c),f.body,f.context,port,signal);
  const results=await Promise.allSettled(Array.from({length:4},()=>run(race)));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(sends,1);
  await assert.rejects(run(race));assert.equal(sends,1);
  const after=await scan(race);assert.equal(after.length,before.length+2);assert.equal((await get(race,f.f.ak,'GRANT'))!.adaptive_launch_enabled,true);
  for(const row of before)if(row.sk!=='GRANT')assert.deepEqual(await get(race,row.pk,row.sk),row);
  assert.ok(!encode(after).includes(f.token));assert.equal((await get(race,'EXECUTION_GLOBAL','CAPACITY'))!.active,0);
  const lost=await clone('lost-claim');let claimCommits=0;
  const lossy={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand'){claimCommits++;throw Error('lost actual commit ACK');}return result;}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(run(lost,lossy));await assert.rejects(run(lost));assert.equal(sends,1);assert.equal(claimCommits,1);
  assert.ok(await get(lost,f.f.pk,'ADAPTIVE_CONTROLLER_START'));assert.equal(await get(lost,f.f.pk,'ADAPTIVE_CONTROLLER_START_ACK'),undefined);
  const uncertain=await clone('lost-send');let unknownSends=0;const lostSend={...transport,start:async()=>{unknownSends++;throw Error(f.token);}};
  await assert.rejects(run(uncertain,db,lostSend),e=>!(e as Error).message.includes(f.token));await assert.rejects(run(uncertain,db,lostSend));assert.equal(unknownSends,1);
  const cancelled=await clone('cancel-before-send');let injected=false;
  const cancelAfterClaim={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand'&&!injected){injected=true;await parent(cancelled).cancel(f.f.binding.parentCampaign);}return result;}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(run(cancelled,cancelAfterClaim));assert.equal(sends,1);assert.equal(await get(cancelled,f.f.pk,'ADAPTIVE_CONTROLLER_START_ACK'),undefined);
  const stale=await clone('stale-watchdog');await db.send(new UpdateCommand({TableName:stale,Key:{pk:'WATCHDOG',sk:'HEALTH'},UpdateExpression:'SET adaptive_scope_hash = :bad',ExpressionAttributeValues:{':bad':hash('wrong')}}));
  await assert.rejects(run(stale));assert.equal(await get(stale,f.f.pk,'ADAPTIVE_CONTROLLER_START'),undefined);assert.equal((await get(stale,f.f.ak,'GRANT'))!.adaptive_launch_enabled,false);
  const raced=await clone('cancel-race');injected=false;
  const cancelBeforeCommit={config:db.config,send:async(c:any,o:any)=>{if(c.constructor.name==='TransactWriteCommand'&&!injected){injected=true;await parent(raced).cancel(f.f.binding.parentCampaign);}return db.send(c,o);}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(run(raced,cancelBeforeCommit));assert.equal(await get(raced,f.f.pk,'ADAPTIVE_CONTROLLER_START'),undefined);assert.equal((await get(raced,f.f.ak,'GRANT'))!.adaptive_launch_enabled,false);
  const sourcePins:Record<string,string>={};for(const name of ['infra/lib/adaptive-controller-start.ts','infra/lib/adaptive-controller-completion-workflow.ts','infra/lib/adaptive-runtime-registry.ts',
   'infra/lib/adaptive-scientific-admission.ts','infra/test/fixtures/adaptive-start.ts','infra/scripts/verify-adaptive-start-local.ts'])sourcePins[name]=digest(await readFile(join(root,name),'utf8'));
  const proof={status:'PASS_LOCAL_ADAPTIVE_CONTROLLER_START',awsCalls:0,actualDynamoDb:true,actualCSharpValidation:true,synthetic:['approved-review','financial-evidence','service-volume-proof','money','clock','accepted-upstream','S3','workflow-description','StartExecution'],
   concurrentCallers:4,startSends:sends,lostClaimSends:0,lostStartAckSends:unknownSends,parentCancelBeforeSend:true,parentCancelRaceAtomic:true,wrongWatchdogWithheldActivation:true,
   globalActive:0,budgetUnchanged:true,sessionUnchanged:true,realLaunchAuthorized:false,billingVerified:false,reviewHash:hash(f.review),registryHash:f.loaded.registryHash,sourcePins,controllerPins:f.f.f.pins};
  for(const[name,value]of Object.entries({verification:proof,before,after,review:f.review}))await writeFile(join(out,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});
  await writeFile(join(out,'workflow.json'),f.definition,{flag:'wx'});console.log(JSON.stringify({out,...proof}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
