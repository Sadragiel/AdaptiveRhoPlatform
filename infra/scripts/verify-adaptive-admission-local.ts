/** Actual loopback DynamoDB transactions + C# create/inspect. All money, review,
 * pricing, ancestors and time are SYNTHETIC. No AWS account or task launches. */
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand,ScanCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {AdaptiveScientificAdmissionStore} from '../lib/adaptive-scientific-admission.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {AdaptiveRuntimeRegistry,tokenFreeAdaptiveWork,type AdaptiveRuntimePackage} from '../lib/adaptive-runtime-registry.js';
import {admissionFixture,signal,encode,digest} from '../test/fixtures/adaptive-admission.js';
async function main(){
 assert.equal(process.argv.length,3);const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const f=await admissionFixture(),root=resolve('..'),out=join(root,'artifacts/step14b',`adaptive-admission-local-${Date.now()}`);
 await mkdir(out,{recursive:false});const raw=new DynamoDBClient({region:'us-east-1',endpoint,credentials:{accessKeyId:'local',secretAccessKey:'local'},maxAttempts:1,
  requestHandler:{connectionTimeout:2000,requestTimeout:5000}}),db=DynamoDBDocumentClient.from(raw),base=`adaptive-admission-${Date.now()}`;
 const get=async(table:string,pk:string,sk:string)=>(await db.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}))).Item;
 const put=async(table:string,Item:any)=>db.send(new PutCommand({TableName:table,Item,ConditionExpression:'attribute_not_exists(pk)'}));
 const scan=async(table:string)=>(await db.send(new ScanCommand({TableName:table,ConsistentRead:true}))).Items!;
 const parent=(table:string)=>new ScientificCampaignStoreV2(db,table,()=>f.now);
 const store=(table:string,client=db)=>new AdaptiveScientificAdmissionStore(client,table,f.input,encode(f.review),digest(encode(f.review)),
  {campaign:parent(table),completed:parent(table).completed.bind(parent(table)),read:f.f.ports.read},f.f.processor,()=>f.now);
 const seed=async(suffix:string)=>{const table=`${base}-${suffix}`;await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',
  KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  const r=f.f.snapshot.registration,p=new ScientificCampaignStoreV2(db,table,()=>r.registeredAt);
  await p.register(r.campaignId,r.configurationHash,r.envelope,r.rates,r.deadline);await p.bindWorkflow(r.campaignId,r.configurationHash,f.binding.workflowExecutionArn);
  assert.equal((await p.inspect(r.campaignId)).digest,f.binding.parentDigest);
  for(const row of f.rows)if(row.sk.startsWith('STAGE_RESULT#')||row.pk==='EXECUTION_GLOBAL')await put(table,row);
  // Existing parent allocations are opaque fixtures, must be byte-for-byte unchanged.
  await put(table,{pk:`SCIENTIFIC_OBSERVER_GRANT#${r.campaignId}`,sk:'OBSERVER_GRANT',synthetic:true,reserved_micro_usd:400});
  await put(table,{pk:`SCIENTIFIC_VALIDATOR_GRANT#${r.campaignId}`,sk:'VALIDATOR_GRANT',synthetic:true,reserved_micro_usd:600});
  return table;
 };
 try{
  const table=await seed('race'),before=await scan(table);let commits=0,lose=true;
  const lossy={config:db.config,send:async(c:any,o:any)=>{const response=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand'){commits++;if(lose){lose=false;throw Error('lost committed ACK');}}return response;}} as unknown as DynamoDBDocumentClient;
  const results=await Promise.all(Array.from({length:4},()=>store(table,lossy).admit(signal)));assert.equal(commits,1);
  assert.ok(results.every(r=>r.admissionHash===results[0].admissionHash&&r.launchAuthorized===false));
  assert.equal((await get(table,'MONTH#1970-01','EXECUTION_RESERVATIONS'))!.reserved_micro_usd,f.review.parentReservedMicroUsd+100000);
  assert.equal((await store(table).admit(signal)).replayed,true);assert.equal(commits,1);
  const sessions=new AdaptiveSessionStore(db,table,f.f.processor,f.binding.grantHash,()=>f.now),s=await sessions.inspect(f.binding.adaptiveCampaign,signal);
  assert.equal(s.digest,f.binding.initialSessionHash);assert.equal(s.summary.active,0);assert.equal(s.summary.starts,0);
  assert.equal((await sessions.fundingStatus(f.binding.adaptiveCampaign,signal)).launchEnabled,false);
  const after=await scan(table);assert.equal(after.length,before.length+5);
  for(const row of before)if(row.sk!=='EXECUTION_RESERVATIONS')assert.deepEqual(await get(table,row.pk,row.sk),row);
  // Reciprocal fencing: legacy launch loses after adaptive admission.
  await assert.rejects(parent(table).reserve(f.binding.parentCampaign,'legacy-after','execution'),e=>(e as Error).name==='TransactionCanceledException');
  await assert.rejects(parent(table).reserveInputs(f.input.body,'execution','legacy-input-after',f.f.ports.read),e=>(e as Error).name==='TransactionCanceledException');
  // Legacy winner immediately before the admission transaction: no adaptive rows/debit.
  const legacy=await seed('legacy-wins');let inject=true;
  const legacyWins={config:db.config,send:async(c:any,o:any)=>{if(c.constructor.name==='TransactWriteCommand'&&inject){inject=false;await parent(legacy).reserve(f.binding.parentCampaign,'legacy-before','execution');}return db.send(c,o);}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(store(legacy,legacyWins).admit(signal));assert.equal(await get(legacy,f.ak,'GRANT'),undefined);
  assert.equal((await get(legacy,'MONTH#1970-01','EXECUTION_RESERVATIONS'))!.reserved_micro_usd,f.review.parentReservedMicroUsd);
  // Independent concurrent monthly debit is preserved; stale CAS cannot overwrite it.
  const money=await seed('monthly-race');inject=true;
  const monthWins={config:db.config,send:async(c:any,o:any)=>{if(c.constructor.name==='TransactWriteCommand'&&inject){inject=false;await db.send(new UpdateCommand({TableName:money,
   Key:{pk:'MONTH#1970-01',sk:'EXECUTION_RESERVATIONS'},UpdateExpression:'SET reserved_micro_usd = :v',ExpressionAttributeValues:{':v':3950000}}));}return db.send(c,o);}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(store(money,monthWins).admit(signal));assert.equal(await get(money,f.ak,'GRANT'),undefined);
  assert.equal((await get(money,'MONTH#1970-01','EXECUTION_RESERVATIONS'))!.reserved_micro_usd,3950000);await assert.rejects(store(money).admit(signal),/monthly/);
  // Cancellation racing with the final transaction is fenced by actual parent CAS.
  const cancel=await seed('cancel');inject=true;
  const cancelWins={config:db.config,send:async(c:any,o:any)=>{if(c.constructor.name==='TransactWriteCommand'&&inject){inject=false;await parent(cancel).cancel(f.binding.parentCampaign);}return db.send(c,o);}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(store(cancel,cancelWins).admit(signal));assert.equal(await get(cancel,f.ak,'SESSION'),undefined);
  assert.equal((await get(cancel,'MONTH#1970-01','EXECUTION_RESERVATIONS'))!.reserved_micro_usd,f.review.parentReservedMicroUsd);
  // Freeze runtime scope after admission, with real DB fences and synthetic
  // immutable-object transport. No token, profile redeploy or launch required.
  const runtimePackage:AdaptiveRuntimePackage={schemaVersion:'14B.adaptive-runtime-package.1',prepared:f.prepared,bindingRaw:f.input.bindingRaw,
   work:tokenFreeAdaptiveWork(f.input.body),options:f.input.options,completionFunctionArn:'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1'},runtimeRaw=encode(runtimePackage),objects=new Map<string,Buffer>();let objectsCreated=0;
  const objectPort={putIfAbsent:async(key:string,bytes:Uint8Array)=>{if(objects.has(key))assert.ok(objects.get(key)!.equals(Buffer.from(bytes)));else{objects.set(key,Buffer.from(bytes));objectsCreated++;}return 'local-v1';},
   read:async(key:string,version:string)=>{assert.equal(version,'local-v1');const bytes=objects.get(key);if(!bytes)throw Error('missing exact version');return Buffer.from(bytes);}};
  let registryCommits=0,registryLost=true;
  const registryDb={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand'){registryCommits++;if(registryLost){registryLost=false;throw Error('lost registry commit ACK');}}return result;}} as unknown as DynamoDBDocumentClient;
  const registry=new AdaptiveRuntimeRegistry(registryDb,table,objectPort);
  assert.equal(await registry.loadOptional(f.binding.parentCampaign,signal),null);
  const runtimeResults=await Promise.all(Array.from({length:4},()=>registry.publishAndRegister(runtimeRaw,signal,f.now)));
  assert.equal(registryCommits,1);assert.equal(objectsCreated,1);assert.ok(runtimeResults.every(r=>r.packageHash===digest(runtimeRaw)));
  assert.equal((await registry.load(f.binding.parentCampaign,signal)).controller.grantHash,f.binding.grantHash);
  assert.equal((await registry.loadOptional(f.binding.parentCampaign,signal))!.registryHash,runtimeResults[0].registryHash);
  assert.equal((await registry.publishAndRegister(runtimeRaw,signal,f.now)).registryHash,runtimeResults[0].registryHash);assert.equal(registryCommits,1);
  const frozenRows=await scan(table);for(const row of after)assert.deepEqual(await get(table,row.pk,row.sk),row);assert.equal(frozenRows.length,after.length+1);
  const firstKey=[...objects.keys()][0],savedObject=objects.get(firstKey)!;objects.set(firstKey,Buffer.from('{}'));
  await assert.rejects(registry.load(f.binding.parentCampaign,signal));await assert.rejects(registry.loadOptional(f.binding.parentCampaign,signal));objects.set(firstKey,savedObject);
  const registryCancel=await seed('registry-cancel');await store(registryCancel).admit(signal);inject=true;
  const cancelledRegistryDb={config:db.config,send:async(c:any,o:any)=>{if(c.constructor.name==='TransactWriteCommand'&&inject){inject=false;await parent(registryCancel).cancel(f.binding.parentCampaign);}return db.send(c,o);}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(new AdaptiveRuntimeRegistry(cancelledRegistryDb,registryCancel,objectPort).publishAndRegister(runtimeRaw,signal,f.now));
  assert.equal(await get(registryCancel,f.pk,'RUNTIME_BINDING'),undefined);
  const sourcePins:Record<string,string>={};for(const name of ['infra/lib/adaptive-admission-budget.ts','infra/lib/adaptive-scientific-admission.ts','infra/lib/adaptive-runtime-registry.ts','infra/lib/adaptive-versioned-objects.ts','infra/scripts/verify-adaptive-admission-local.ts'])sourcePins[name]=digest(await readFile(join(root,name),'utf8'));
  const proof={status:'PASS_LOCAL_DISARMED_ADMISSION',awsCalls:0,actualDynamoDb:true,actualCSharpValidation:true,synthetic:['financial-review','rates','money','clock','accepted-upstream-seed'],
   commits,concurrentWriters:4,lostAckReconciled:true,additionalReservedMicroUsd:100000,combinedReservedMicroUsd:f.review.parentReservedMicroUsd+100000,
   parentAndExistingAllocationsUnchanged:true,legacyExclusionBothDirections:true,monthlyCasRace:true,cancelRace:true,globalActive:0,launchAuthorized:false,
   billingVerified:false,sourcePins,controllerPins:f.f.pins,admissionHash:results[0].admissionHash,
   runtimeRegistry:{commits:registryCommits,objectsCreated,syntheticObjectTransport:true,lostAckReconciled:true,cancelRace:true,corruptionRejected:true,registryHash:runtimeResults[0].registryHash,packageHash:digest(runtimeRaw)}};
  for(const[name,value]of Object.entries({'verification.json':proof,'before.json':before,'after.json':after,'review.json':f.review,'budget.json':f.budget,'binding.json':f.binding,
   'prepared.json':f.prepared,'runtime-package.json':runtimePackage,'runtime-rows.json':frozenRows}))await writeFile(join(out,name),JSON.stringify(value,null,2),{flag:'wx'});
  console.log(JSON.stringify({out,...proof}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
