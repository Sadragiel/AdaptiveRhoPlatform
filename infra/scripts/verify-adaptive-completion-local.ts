/** LOCAL ONLY. Real DynamoDB transactions + actual C# inspect + Python equation
 * replay of saved workers. Funding/ECS/time/publication/callback are synthetic.
 * No new worker, AWS call or real financial reservation. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand,UpdateCommand,ScanCommand} from '@aws-sdk/lib-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {adaptiveEquationProcess,adaptiveEquationSources} from '../lib/adaptive-equation-process.js';
import {inspectAdaptiveScientificSource} from '../lib/adaptive-scientific-lineage.js';
import {inspectAdaptiveScientificExecution,type AdaptiveScientificFinalizationPorts} from '../lib/adaptive-scientific-finalization.js';
import {boundAdaptiveCompletion,type AdaptiveCompletionProfile} from '../lib/adaptive-completion-host.js';
import {tokenFreeAdaptiveWork} from '../lib/adaptive-runtime-registry.js';
import {AdaptiveScientificCompletionStore,adaptiveScientificInputDigest,publishAdaptiveScientificPair,sendAdaptiveScientificCallback,type AdaptiveCompletionBinding} from '../lib/adaptive-scientific-completion.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import type {CampaignEnvelopeV2} from '../lib/scientific-campaign-v2.js';
import {loadLocalLineageFixture,localEvidencePath} from './adaptive-lineage-local-fixture.js';
const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v)));
async function main(){
 assert.equal(process.argv.length,5);const endpoint=process.argv[2];assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const fixture=localEvidencePath(process.argv[3]),worker=localEvidencePath(process.argv[4]),root=resolve(__dirname,'../..'),
  out=join(root,'artifacts/step14b',`adaptive-completion-local-${Date.now()}`),signal=new AbortController().signal;
 await mkdir(out,{recursive:false});const load=async(path:string)=>JSON.parse(await readFile(path,'utf8'));
 const f=await loadLocalLineageFixture(fixture),options=await load(join(dirname(fixture),'options.json')),
  saved=await load(join(worker,'verification.json')),state=await load(join(worker,'session.json')),initial=await readFile(join(worker,'initial-session.json'));
 assert.equal(saved.cloud,false);assert.equal(saved.sourceBundleSupplied,true);assert.equal(saved.attempts,2);
 const plan=state.Campaign.Boundary.Plan,now=state.LastObservedUnixSeconds,deadline=plan.DeadlineUnixSeconds;
 assert.ok(now<deadline);const clock=()=>now;
 const pins:Record<string,string>={},equationPins:Record<string,string>={},dll=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll');
 for(const name of(await readdir(dirname(dll))).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())pins[name]=contentHash(await readFile(join(dirname(dll),name)));
 const controller=adaptiveControllerProcess({dotnet:join(process.env.ProgramFiles!,'dotnet/dotnet.exe'),dll,cwd:root,timeoutMs:10000,pins});
 for(const name of adaptiveEquationSources)equationPins[name]=contentHash(await readFile(join(root,'python',name)));
 const equation=adaptiveEquationProcess({python:join(root,'.venv/Scripts/python.exe'),root:join(root,'python'),pins:equationPins});
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const db=DynamoDBDocumentClient.from(raw),table=`adaptive-completion-${Date.now()}`;
 const create=async(name:string)=>raw.send(new CreateTableCommand({TableName:name,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
 const get=async(name:string,pk:string,sk:string)=>(await db.send(new GetCommand({TableName:name,Key:{pk,sk},ConsistentRead:true}))).Item!;
 const put=async(name:string,Item:any)=>db.send(new PutCommand({TableName:name,Item,ConditionExpression:'attribute_not_exists(pk)'}));
 const snapshotRow=(pk:string,sk:string,version:string,doc:unknown,extra:any={})=>({pk,sk,version,canonical:encode(doc),digest:hash(doc),...extra});
 try{
  await create(table);const parent=new ScientificCampaignStoreV2(db,table,()=>now-300);
  const image='sha256:'+'a'.repeat(64),envelope:CampaignEnvelopeV2={version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
   stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:f.f.images[s]??image,taskDeadlineSeconds:1}])) as CampaignEnvelopeV2['stages'],stopGraceSeconds:1,overheadMicroUsd:1000,maximumMicroUsd:1000000};
  const rates={id:'SYNTHETIC_LOCAL_NO_PRICING_CLAIM',validUntilEpochSeconds:deadline+1000,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1};
  await parent.register(f.f.campaign,f.f.configurationHash,envelope,rates,deadline);
  const workflow='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:local-completion';
  await parent.bindWorkflow(f.f.campaign,f.f.configurationHash,workflow);
  const pk=`SCIENTIFIC_CAMPAIGN#${f.f.campaign}`,ak=`ADAPTIVE_CAMPAIGN#${plan.CampaignId}`,grantHash='sha256:'+'c'.repeat(64);
  // Saved semantic upstream fixture, explicitly synthetic accepted-store seeding.
  for(const ref of f.f.refs)await put(table,snapshotRow(pk,`STAGE_RESULT#${ref.stage}`,'14B.stage-result.2',{artifact:ref,inputDigest:image,validatorHash:image},{artifact_canonical:encode(ref)}));
  const metadata=JSON.parse(f.body);delete metadata.callback_token_hash;metadata.task_token='synthetic-local-capability-do-not-persist';const body=encode(metadata);
  const parentPorts={campaign:parent,completed:parent.completed.bind(parent),read:f.ports.read};
  const source=await inspectAdaptiveScientificSource(body,options,parentPorts,signal,clock),snapshot=await parent.inspect(f.f.campaign);
  const dispatches=new Map<string,string>(),receipts=new Map<string,string>(),objects=new Map<string,Buffer>();
  for(let i=0;i<2;i++){
   const dispatch=await readFile(join(worker,`dispatch-${i}.json`),'utf8'),d=JSON.parse(dispatch),receipt=await readFile(join(worker,`acceptance-${i}.json`),'utf8'),a=JSON.parse(receipt);
   dispatches.set(d.token,dispatch);receipts.set(d.token,receipt);objects.set(encode([d.input.key,d.input.version]),await readFile(join(worker,'input.json')));
   objects.set(encode([a.result.key,a.result.version]),await readFile(join(worker,`result-${i}.json`)));
   await put(table,{pk:ak,sk:`DISPATCH#${d.token}`,version:'14B.adaptive-effect.1',canonical:dispatch,digest:contentHash(Buffer.from(dispatch)),created_at:now,grant_hash:grantHash});
  }
  const d=JSON.parse([...dispatches.values()][0]);assert.equal(source.sourceHash,d.input.sha256);
  await put(table,snapshotRow(ak,'SESSION','14B.adaptive-store.1',state,{revision:state.Revision,initial_digest:contentHash(initial),grant_hash:grantHash}));
  const sessions=new AdaptiveSessionStore(db,table,controller,grantHash,clock),session=await sessions.inspect(plan.CampaignId,signal);
  const scope={campaign:plan.CampaignId,initialSessionHash:contentHash(initial),lineageHash:source.lineageHash,runtimeInventoryHash:hash(saved.workerPins),validatorSourceHash:equation.sourceHash,runtime:d.runtime,executionEnvironment:'local-simulation' as const};
  const finalization:AdaptiveScientificFinalizationPorts={parent:parentPorts,sessions,equation,
   receipts:{read:async(_c,t)=>receipts.get(t)??null,putOnce:async()=>{throw Error('read only');}},
   read:async(r)=>{const b=objects.get(encode([r.key,r.version]));if(!b)throw Error('no exact saved version');return Buffer.from(b);},
   observe:async(dispatch,taskId)=>{const x=JSON.parse(dispatch);return {taskArn:taskId,clusterArn:x.runtime.cluster,taskDefinitionArn:x.runtime.taskDefinition,startedBy:x.token,
    createdAt:new Date((x.deadline-x.runtime.taskSeconds)*1000),lastStatus:'STOPPED',cpu:'1024',memory:'2048',launchType:'FARGATE',containers:[{name:'worker',imageDigest:x.runtime.imageDigest,lastStatus:'STOPPED',exitCode:0}],
    tags:Object.entries({AdaptiveCampaignId:x.campaign,AdaptiveAttemptId:x.token,AdaptivePlanHash:x.planHash,AdaptiveDispatchHash:contentHash(Buffer.from(dispatch)),AdaptiveEpochId:x.epochId,AdaptiveConfigurationHash:x.configurationHash}).map(([key,value])=>({key,value}))};}};
  const receipt=await inspectAdaptiveScientificExecution(body,options,scope,finalization,signal,clock);
  assert.equal(JSON.parse(receipt.canonical).discreteLog,'23');
  const binding:AdaptiveCompletionBinding={schemaVersion:'14B.adaptive-parent-binding.1',parentCampaign:f.f.campaign,configurationHash:f.f.configurationHash,parentDigest:snapshot.digest,parentRevision:snapshot.revision,
   adaptiveCampaign:plan.CampaignId,grantHash,initialSessionHash:scope.initialSessionHash,lineageHash:scope.lineageHash,runtimeHash:hash(d.runtime),runtimeInventoryHash:scope.runtimeInventoryHash,
   validatorSourceHash:equation.sourceHash,inputDigest:adaptiveScientificInputDigest(body),workflowExecutionArn:workflow,producerImageDigest:image,deadline,executionEnvironment:'local-simulation'};
  const bindingRaw=encode(binding),summary=session.summary;
  // Test-only parent binding+grant. No assertion of real full-cost allocation.
  await put(table,snapshotRow(pk,'ADAPTIVE_BINDING',binding.schemaVersion,binding,{enabled:true}));
  await put(table,{pk:ak,sk:'GRANT',grant_hash:grantHash,initial_session_hash:scope.initialSessionHash,funded:true,cancelled:false,maximum_micro_usd:summary.budget,per_start_micro_usd:summary.perStart,
   maximum_starts:summary.maxStarts,maximum_workers:summary.maxWorkers,deadline,runtime_hash:binding.runtimeHash,parent_binding_hash:hash(binding)});
  await put(table,{pk:'EXECUTION_GLOBAL',sk:'CAPACITY',active:0});
  const published=new Map<string,Buffer>(),publication={guard:async()=>{},putIfAbsent:async(key:string,bytes:Uint8Array)=>{
   const ref=encode([key,'local-v1']);if(published.has(ref)){assert.deepEqual(published.get(ref),Buffer.from(bytes));return 'local-v1';}published.set(ref,Buffer.from(bytes));return 'local-v1';},
   read:async(key:string,version:string)=>{const bytes=published.get(encode([key,version]));if(!bytes)throw Error('no published version');return Buffer.from(bytes);}};
  const pair=await publishAdaptiveScientificPair(body,receipt,bindingRaw,publication,signal);
  const seed=(await db.send(new ScanCommand({TableName:table,ConsistentRead:true}))).Items!;
  assert.ok(seed.length<25);const moneyKey=`MONTH#${snapshot.registration.month}`,moneyBefore=await get(table,moneyKey,'EXECUTION_RESERVATIONS');
  const store=(name=table,client=db)=>new AdaptiveScientificCompletionStore(client,name,bindingRaw,{parent:new ScientificCampaignStoreV2(db,name,clock),sessions:new AdaptiveSessionStore(db,name,controller,grantHash,clock),read:publication.read},clock);
  // Both legacy reserve APIs must be fenced by the opt-in binding.
  await assert.rejects(parent.reserve(f.f.campaign,'legacy-exec','execution'),e=>(e as Error).name==='TransactionCanceledException');
  await assert.rejects(parent.reserveInputs(body,'execution','legacy-input',f.ports.read),e=>(e as Error).name==='TransactionCanceledException');
  assert.equal((await parent.inspect(f.f.campaign)).state.attempts.length,0);
  let commits=0,lose=true;
  const lossy={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand'){commits++;if(lose){lose=false;throw Error('lost actual committed ACK');}}return result;}} as unknown as DynamoDBDocumentClient;
  const races=await Promise.all(Array.from({length:4},()=>store(table,lossy).accept(body,receipt,pair,signal)));
  assert.equal(commits,1);assert.ok(races.every(r=>r.completionHash===races[0].completionHash));
  let sends=0;const port={sendSuccess:async(token:string,output:string)=>{assert.equal(token,metadata.task_token);assert.equal(JSON.parse(output).reduction.sha256,pair.reduction.sha256);sends++;}};
  const callbacks=await Promise.allSettled(Array.from({length:4},()=>sendAdaptiveScientificCallback(store(),body,port,signal)));
  assert.equal(callbacks.filter(r=>r.status==='fulfilled').length,1);assert.equal(sends,1);
  const gate=await store().verifyWorkflowResult(body,{schemaVersion:'14B.adaptive-completion.1',experimentId:binding.parentCampaign,
   configurationHash:binding.configurationHash,...pair,completionHash:races[0].completionHash},workflow,signal);
  assert.equal(gate.verified,true);assert.equal(gate.completionHash,races[0].completionHash);
  await assert.rejects(sendAdaptiveScientificCallback(store(),body,port,signal));assert.equal(sends,1);
  assert.deepEqual(await get(table,moneyKey,'EXECUTION_RESERVATIONS'),moneyBefore);assert.equal((await get(table,'EXECUTION_GLOBAL','CAPACITY')).active,0);
  const acceptedRows=(await db.send(new ScanCommand({TableName:table,ConsistentRead:true}))).Items!;
  assert.ok(!encode(acceptedRows).includes(metadata.task_token));
  const clone=async(suffix:string)=>{const name=`${table}-${suffix}`;await create(name);for(const item of seed)await put(name,item);return name;};
  // Positive control: identical legacy inputs succeed when no adaptive binding
  // exists, proving the negative checks were not just unrelated prerequisites.
  const legacyTable=`${table}-legacy-control`;await create(legacyTable);
  for(const item of seed)if(item.sk!=='ADAPTIVE_BINDING')await put(legacyTable,item);
  const legacy=new ScientificCampaignStoreV2(db,legacyTable,()=>now-300);
  assert.equal((await legacy.reserve(f.f.campaign,'legacy-exec','execution')).created,true);
  assert.equal((await legacy.reserveInputs(body,'execution','legacy-input',f.ports.read)).created,true);
  assert.equal((await get(legacyTable,'EXECUTION_GLOBAL','CAPACITY')).active,2);
  // These are synthetic reservations only; never ECS tasks. In-memory fixture
  // is stopped at QA completion, not persisted or represented as cloud capacity.
  const lostTable=await clone('lost-callback');await store(lostTable).accept(body,receipt,pair,signal);lose=true;let lostSends=0;
  await assert.rejects(sendAdaptiveScientificCallback(store(lostTable,lossy),body,{sendSuccess:async()=>{lostSends++;}},signal));
  assert.ok(await get(lostTable,pk,'CALLBACK_INTENT#execution'));
  await assert.rejects(sendAdaptiveScientificCallback(store(lostTable),body,{sendSuccess:async()=>{lostSends++;}},signal));assert.equal(lostSends,0);
  const cancelTable=await clone('cancel-race');let injected=false;
  const cancelledClient={config:db.config,send:async(c:any,o:any)=>{
   if(c.constructor.name==='TransactWriteCommand'&&!injected){injected=true;await db.send(new UpdateCommand({TableName:cancelTable,Key:{pk:ak,sk:'GRANT'},UpdateExpression:'SET cancelled = :v',ExpressionAttributeValues:{':v':true}}));}
   return db.send(c,o);
  }} as unknown as DynamoDBDocumentClient;
  await assert.rejects(store(cancelTable,cancelledClient).accept(body,receipt,pair,signal));
  for(const sk of ['ADAPTIVE_COMPLETION','STAGE_RESULT#execution','STAGE_RESULT#reduction'])assert.equal(await get(cancelTable,pk,sk),undefined);
  // Host composition replays the same two real saved workers. Registry lookup,
  // S3/ECS/callback transport and Lambda context here are synthetic; the registry
  // has its own separate real-DynamoDB admission QA. No deployment/live claim.
  const hostTable=await clone('host'),lostHostTable=await clone('host-lost'),
   functionArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-completion:1',
   controllerExecution='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-adaptive-controller:local-completion',
   registryCanonical=encode({fixture:'synthetic-registry-loader-not-an-admission-proof'}),registryHash=contentHash(Buffer.from(registryCanonical));
  for(const name of [hostTable,lostHostTable])await put(name,snapshotRow(pk,'RUNTIME_BINDING','14B.adaptive-runtime-binding.1',JSON.parse(registryCanonical)));
  const profile:AdaptiveCompletionProfile={schemaVersion:'14B.adaptive-completion-profile.1',account:'000000000000',parents:[binding.parentCampaign],producerImageDigest:image,
   runtimeHash:binding.runtimeHash,runtimeInventoryHash:binding.runtimeInventoryHash,validatorSourceHash:binding.validatorSourceHash,executionEnvironment:'local-simulation'};
  const loaded:any={binding,package:{bindingRaw,work:tokenFreeAdaptiveWork(body),options,completionFunctionArn:functionArn},registryHash,controller:{runtime:d.runtime,executionArn:controllerExecution}};
  const context={invokedFunctionArn:functionArn,functionVersion:'1',awsRequestId:'11111111-1111-4111-8111-111111111111'},
   event={operation:'complete',executionArn:controllerExecution,work:JSON.parse(body)};
  let hostSends=0,hostOutput:any;
  const host=(name:string,client=db)=>boundAdaptiveCompletion(profile,{load:async()=>loaded},async()=>{
   const hostParent=new ScientificCampaignStoreV2(db,name,clock),hostSessions=new AdaptiveSessionStore(db,name,controller,grantHash,clock);
   return {store:store(name,client),objects:publication,finalization:{...finalization,parent:{...parentPorts,campaign:hostParent,completed:hostParent.completed.bind(hostParent)},sessions:hostSessions},
    sendSuccess:async(token,output)=>{assert.equal(token,metadata.task_token);hostOutput=JSON.parse(output);hostSends++;}};
  },clock);
  const hostResults=await Promise.allSettled(Array.from({length:4},()=>host(hostTable)(event,context,signal)));
  assert.equal(hostResults.filter(r=>r.status==='fulfilled').length,1);assert.equal(hostSends,1);
  assert.equal(hostOutput.completionHash,races[0].completionHash);
  await assert.rejects(host(hostTable)(event,{...context,awsRequestId:'22222222-2222-4222-8222-222222222222'},signal));
  const hostRows=(await db.send(new ScanCommand({TableName:hostTable,ConsistentRead:true}))).Items!;
  assert.ok(!encode(hostRows).includes(metadata.task_token));
  const verifiedHost=await host(hostTable)({operation:'verify-adaptive-pair',executionArn:workflow,output:hostOutput},context,signal);
  assert.ok('verified' in verifiedHost&&verifiedHost.verified);
  const readOnlyRows=(await db.send(new ScanCommand({TableName:hostTable,ConsistentRead:true}))).Items!;
  const sortRows=(rows:any[])=>rows.sort((a,b)=>encode([a.pk,a.sk]).localeCompare(encode([b.pk,b.sk])));
  assert.deepEqual(sortRows(readOnlyRows),sortRows(hostRows));
  const loseHost={config:db.config,send:async(c:any,o:any)=>{const result=await db.send(c,o);if(c.constructor.name==='TransactWriteCommand')throw Error('lost actual host claim ACK');return result;}} as unknown as DynamoDBDocumentClient;
  await assert.rejects(host(lostHostTable,loseHost)(event,context,signal));
  assert.ok(await get(lostHostTable,pk,'ADAPTIVE_COMPLETION_HOST'));
  await assert.rejects(host(lostHostTable)(event,context,signal));assert.equal(hostSends,1);
  for(const sk of ['ADAPTIVE_COMPLETION','CALLBACK_INTENT#execution'])assert.equal(await get(lostHostTable,pk,sk),undefined);
  assert.deepEqual(await get(hostTable,moneyKey,'EXECUTION_RESERVATIONS'),moneyBefore);
  assert.equal((await get(hostTable,'EXECUTION_GLOBAL','CAPACITY')).active,0);
  const sourcePins:Record<string,string>={};for(const path of ['infra/lib/adaptive-scientific-completion.ts','infra/lib/scientific-campaign-store-v2.ts','infra/lib/adaptive-scientific-finalization.ts',
   'infra/lib/adaptive-completion-host.ts','infra/lib/adaptive-runtime-registry.ts','infra/lib/adaptive-versioned-objects.ts',
   'infra/scripts/verify-adaptive-completion-local.ts'])sourcePins[path]=contentHash(await readFile(join(root,path)));
  const proof={status:'PASS_LOCAL_DURABLE_ADAPTIVE_PAIR',awsCalls:0,actualDynamoDb:true,actualCSharpValidation:true,independentEquation:true,discreteLog:'23',datasetSplit:'test',
   workers:'replay-of-two-saved-actual-workers-no-new-run',synthetic:['funding','clock','ECS','object-publication','callback-transport','upstream-acceptance-seed'],
   transactionRaceWinners:1,callbackSends:sends,lostAcceptanceAckReconciled:true,lostCallbackAckSends:lostSends,cancellationRaceAtomic:true,legacyReserveApisFenced:true,legacyPositiveControl:true,
   moneyUnchanged:true,globalActive:0,workflowPairGateVerified:true,bindingHash:hash(binding),completionHash:races[0].completionHash,pair,sourcePins,controllerPins:pins,equationPins,fixtureHash:f.rawHash,billingVerified:false,
   completionHost:{concurrentInvocations:4,winners:1,callbackSends:hostSends,lostClaimAckSends:0,readOnlyVerification:true,registryHash,syntheticRegistryLookup:true,controllerExecution,functionArn}};
  await writeFile(join(out,'binding.json'),bindingRaw,{flag:'wx'});await writeFile(join(out,'execution.json'),receipt.canonical,{flag:'wx'});
  await writeFile(join(out,'objects.json'),encode(Object.fromEntries([...published].map(([key,b])=>[key,b.toString('base64')]))),{flag:'wx'});
  await writeFile(join(out,'rows.json'),encode(acceptedRows),{flag:'wx'});await writeFile(join(out,'verification.json'),JSON.stringify(proof,null,2),{flag:'wx'});
  await writeFile(join(out,'host-rows.json'),encode(hostRows),{flag:'wx'});
  console.log(JSON.stringify({out,...proof}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
