/** Actual C# worker + controller + DynamoDB Local. Synthetic task identities and
 * funding. NO AWS requests, credential validation or cloud-authentication claim. */
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,relative,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {Readable} from 'node:stream';
import type {S3Client} from '@aws-sdk/client-s3';
import {DynamoDBClient,CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand,GetCommand,UpdateCommand,ScanCommand} from '@aws-sdk/lib-dynamodb';
import {adaptiveControllerProcess} from '../lib/adaptive-controller-process.js';
import {AdaptiveSessionStore} from '../lib/adaptive-session-store.js';
import {runAdaptiveScientificWorker} from '../lib/adaptive-scientific-worker.js';
import {verifyAdaptiveResult} from '../lib/adaptive-result.js';
import {collectAdaptiveResult,inspectAdaptiveCampaignReport} from '../lib/adaptive-result-collector.js';
import {DynamoAdaptiveAcceptanceStore} from '../lib/adaptive-acceptance-store.js';
import {adaptiveEquationProcess,adaptiveEquationSources} from '../lib/adaptive-equation-process.js';
import {DynamoAdaptiveWorkerInbox} from '../lib/adaptive-worker-inbox.js';
import {adaptiveWorkerGateway} from '../lib/adaptive-worker-gateway.js';
import {AdaptiveWorkerHttp} from '../lib/adaptive-worker-http.js';
import {AdaptiveWorkerArtifacts} from '../lib/adaptive-worker-artifacts.js';
import {runAdaptiveTransportWorker} from '../lib/adaptive-worker-host.js';
import {DynamoAdaptiveInboxReader} from '../lib/adaptive-inbox-reader.js';
import {observeAdaptiveInbox} from '../lib/adaptive-inbox-observer.js';
import {collectAdaptiveInboxResult} from '../lib/adaptive-result-discovery.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import type {AdaptiveTaskDispatch,AdaptiveTaskRuntime} from '../lib/adaptive-task-lifecycle.js';
import {parseScientificBundle} from '../lib/scientific-worker.js';

const digest=(x:unknown)=>contentHash(Buffer.from(JSON.stringify(x)));
async function main(){
 const endpoint=process.argv[2],transport=process.argv[3]==='--transport',collect=transport||process.argv[3]==='--collect',sourcePath=process.argv[4]==='--source-bundle'?process.argv[5]:undefined;
 assert.equal(process.argv.length,sourcePath?6:collect?4:3);assert.ok(!sourcePath||collect);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 const root=resolve(__dirname,'../..'),out=join(root,'artifacts/step14b',`adaptive-worker-local-${Date.now()}`);
 await mkdir(out,{recursive:true});const signal=new AbortController().signal;
 const dotnet=process.env.ProgramFiles?join(process.env.ProgramFiles,'dotnet/dotnet.exe'):'/usr/bin/dotnet';
 async function inventory(dll:string){const pins:Record<string,string>={};for(const n of(await readdir(dirname(dll))).filter(n=>n.endsWith('.dll')||n.endsWith('.deps.json')||n.endsWith('.runtimeconfig.json')).sort())pins[n]=contentHash(await readFile(join(dirname(dll),n)));return pins;}
 const cli=join(root,'src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll'),worker=join(root,'src/AdaptiveRho.Worker/bin/Debug/net8.0/AdaptiveRho.Worker.dll');
 const controllerPins=await inventory(cli),workerPins=await inventory(worker);
 const compute=adaptiveControllerProcess({dotnet,dll:cli,cwd:root,timeoutMs:10000,pins:controllerPins});
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},requestHandler:{connectionTimeout:2000,requestTimeout:5000}});
 const db=DynamoDBDocumentClient.from(raw),table=`adaptive-worker-local-${Date.now()}`;
 const now=()=>Math.floor(Date.now()/1000);
 try{
  for(const [name,pk,sk]of [[table,'pk','sk'],['adaptive-rho-dev-distinguished-points','scope','point']])
   try{await raw.send(new CreateTableCommand({TableName:name,BillingMode:'PAY_PER_REQUEST',KeySchema:[{AttributeName:pk,KeyType:'HASH'},{AttributeName:sk,KeyType:'RANGE'}],AttributeDefinitions:[{AttributeName:pk,AttributeType:'S'},{AttributeName:sk,AttributeType:'S'}]}));}
   catch(e){if(name!== 'adaptive-rho-dev-distinguished-points'||(e as Error).name!=='ResourceInUseException')throw e;}
  let source:Buffer|undefined;
  if(sourcePath){const path=resolve(sourcePath),rel=relative(join(root,'artifacts/step14b'),path);assert.ok(!rel.startsWith('..')&&!isAbsolute(rel));source=await readFile(path);}
  const sourceDoc=source?JSON.parse(source.toString()):undefined;
  if(source)parseScientificBundle(source,{taskClass:'execution',experimentId:sourceDoc.experiment_id,configurationHash:sourceDoc.configuration_hash},'b'.repeat(40));
  const context=source?Buffer.from(sourceDoc.context.base64,'base64'):await readFile(join(root,'artifacts/generated/step06-smoke/contexts/000000.json')),
   policy=source?Buffer.from(sourceDoc.policy.base64,'base64'):await readFile(join(root,'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json'));
  const expectedScalar=source?JSON.parse(context.toString()).validation_scalar:'203';assert.equal(typeof expectedScalar,'string');
  const injectFailure=collect&&!source;
  const configHash=JSON.parse(policy.toString()).configuration_hash,campaign='local-worker-'+Date.now(),experiment=sourceDoc?.experiment_id??'adaptive-worker-'+Date.now();
  const revision='b'.repeat(40),account='0'.repeat(12),grantHash='sha256:'+'c'.repeat(64);
  const request={SchemaVersion:'14B.adaptive-request.1',Action:'create',Plan:{SchemaVersion:'14B.epoch-plan.2',CampaignId:campaign,
   Parameters:{DistinguishedBits:3,BatchSize:16,WorkerCount:1,TaskAllocation:2,RestartLimit:3,ConfigurationHash:configHash,EpochId:'initial',ExperimentId:experiment},
   LogicalPartitions:2,MaximumConcurrentWorkers:2,MaximumTotalStarts:4,DeadlineUnixSeconds:now()+300},
   Bounds:{MaximumWorkers:2,MinimumSamples:32,MovingWindow:32},MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100,
   TelemetryPolicy:{MinimumWindowMilliseconds:100,MaximumAgeMilliseconds:10000,AlignmentToleranceMilliseconds:2000}};
  const initial=JSON.parse(await compute(JSON.stringify(request),signal)).State;
  await writeFile(join(out,'initial-session.json'),JSON.stringify(initial),{flag:'wx'});
  await db.send(new PutCommand({TableName:table,Item:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT',grant_hash:grantHash,initial_session_hash:digest(initial),funded:true,cancelled:false,
   maximum_micro_usd:10000,per_start_micro_usd:100,maximum_starts:4,maximum_workers:2,deadline:request.Plan.DeadlineUnixSeconds}}));
  const store=new AdaptiveSessionStore(db,table,compute,grantHash,now);await store.create(JSON.stringify(request),signal);
  const receipts=new DynamoAdaptiveAcceptanceStore(db,table),accepted=new Map<string,string>();
  const equationPins:Record<string,string>={};
  for(const name of adaptiveEquationSources)equationPins[name]=contentHash(await readFile(join(root,'python',name)));
  const equation=adaptiveEquationProcess({python:join(root,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python'),root:join(root,'python'),pins:equationPins});
  async function apply(op:string,extra:Record<string,unknown>={}){
   const before=await store.inspect(campaign,signal),s=JSON.parse(before.canonical);
   // One trusted timestamp for the observation AND command. Separate Date.now
   // calls straddling a second boundary are correctly rejected by the reducer.
   const commandNow=op==='observe'?Math.floor((extra.Observation as any).ObservedAtUnixMilliseconds/1000):now();
   const command={RequestId:`worker-${s.Revision}`,ExpectedRevision:s.Revision,Operation:op,
    ExpectedPlanHash:digest(s.Campaign.Boundary.Plan),NowUnixSeconds:commandNow,...extra};
   await writeFile(join(out,`command-${s.Revision}.json`),JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:s,Command:command}),{flag:'wx'});
   return store.apply(campaign,command,signal);
  }
  const runtime:AdaptiveTaskRuntime={cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,taskDefinition:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:1`,
   imageDigest:'sha256:'+'d'.repeat(64),codeRevision:revision,workerDllSha256:workerPins['AdaptiveRho.Worker.dll'],
   taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,
   subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30};
  const inbox=new DynamoAdaptiveWorkerInbox(db,table,grantHash),identity={runtime,roleId:'AROA'+'A'.repeat(17),
   functionAliasArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`,
   functionVersion:'1',urlDomain:'fixture.lambda-url.us-east-1.on.aws'};
  const lambdaContext={invokedFunctionArn:identity.functionAliasArn,functionVersion:'1'};
  const inboxReader=new DynamoAdaptiveInboxReader(db,table,{maximumSamples:128,progressIntervalMilliseconds:100});
  if(collect)await db.send(new UpdateCommand({TableName:table,Key:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT'},
   UpdateExpression:'SET adaptive_launch_enabled = :yes, runtime_hash = :runtime, maximum_task_seconds = :seconds, maximum_progress_samples = :samples, progress_interval_ms = :interval',
   ExpressionAttributeValues:{':yes':true,':runtime':digest(runtime),':seconds':60,':samples':128,':interval':100}}));
  const bundle=source??Buffer.from(JSON.stringify({schema_version:'14A.1',experiment_id:experiment,configuration_hash:configHash,code_revision:revision,
   context:{base64:context.toString('base64'),sha256:contentHash(context)},policy:{base64:policy.toString('base64'),sha256:contentHash(policy)},
   settings:{walk_count:512,distinguished_bits:3,max_segment_steps:256}}));
  await writeFile(join(out,'input.json'),bundle,{flag:'wx'});await writeFile(join(out,'context.json'),context,{flag:'wx'});
  if(injectFailure){
   // Controlled local crash BEFORE the two real scientific processes. Synthetic
   // task identity, but an actually observed child exit, not a worker claim.
   const failedToken='00000000-0000-0000-0000-000000000003',failedTask=runtime.cluster.replace(':cluster/',':task/')+'/'+'3'.repeat(32);
   await db.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:now()}}));
   await apply('reserve',{Token:failedToken,Partition:0});await apply('attach',{Token:failedToken,Fence:1,TaskId:failedTask});
   const exit=await new Promise<number>((resolveExit,reject)=>{const child=spawn(process.execPath,['-e','process.exit(137)'],{env:{},shell:false,windowsHide:true,stdio:'ignore'});
    child.once('error',reject);child.once('close',code=>code===null?reject(Error('missing injected exit')):resolveExit(code));});
   assert.equal(exit,137);await apply('stopped',{Token:failedToken,Fence:1,TaskId:failedTask,ExitCode:exit});
   await writeFile(join(out,'injected-failure.json'),JSON.stringify({token:failedToken,taskId:failedTask,exitCode:exit,syntheticTask:true,actualLocalChildExit:true}),{flag:'wx'});
  }
  const proofs:any[]=[];let reports=0;
  for(let partition=0;partition<2;partition++){
   const healthNow=now();await db.send(new PutCommand({TableName:table,Item:{pk:'WATCHDOG',sk:'HEALTH',last_success:healthNow,
    adaptive_last_success:healthNow,adaptive_version:'14B.adaptive-watchdog.1'}}));
   const token=`00000000-0000-0000-0000-00000000000${partition+1}`,taskId=runtime.cluster.replace(':cluster/',':task/')+'/'+String(partition+1).repeat(32);
   const fence=injectFailure&&partition===0?2:1;
   await apply('reserve',{Token:token,Partition:partition});
   const reserved=await store.inspect(campaign,signal),p=JSON.parse(reserved.canonical).Campaign.Boundary.Plan;
   const d:AdaptiveTaskDispatch={schemaVersion:'14B.adaptive-dispatch.1',campaign,token,fence,planHash:digest(p),epochId:'initial',experimentId:experiment,
    configurationHash:configHash,executionProfileHash:p.Parameters.ExecutionProfileHash,partition,logicalPartitions:2,runtime,
    input:{key:`adaptive/${campaign}/initial/inputs/${contentHash(bundle).slice(7)}.json`,version:'synthetic-local-version',sha256:contentHash(bundle),bytes:bundle.length},deadline:now()+60};
   const dispatch=JSON.stringify(d);await writeFile(join(out,`dispatch-${partition}.json`),dispatch,{flag:'wx'});
   const effect=collect?await store.claimEffect(campaign,reserved.digest,'DISPATCH',token,dispatch,signal):null;
   await apply('attach',{Token:token,Fence:fence,TaskId:taskId});
   const session=(await store.inspect(campaign,signal)).canonical;
   // Synthetic AWS authorizer and DescribeTasks. Real session/inbox persistence;
   // no network/SigV4 authentication or ECS execution is claimed by this fixture.
   const gateway=adaptiveWorkerGateway(identity,{sessions:store,inbox,describe:async()=>({taskArn:taskId,clusterArn:runtime.cluster,
    taskDefinitionArn:runtime.taskDefinition,startedBy:token,lastStatus:'RUNNING',createdAt:new Date((effect?.createdAt??now())*1000),
    cpu:'1024',memory:'2048',launchType:'FARGATE',containers:[{name:'worker',imageDigest:runtime.imageDigest}],
    tags:Object.entries({AdaptiveCampaignId:campaign,AdaptiveAttemptId:token,AdaptivePlanHash:d.planHash,AdaptiveDispatchHash:digest(d),
     AdaptiveEpochId:d.epochId,AdaptiveConfigurationHash:d.configurationHash}).map(([key,value])=>({key,value}))})},
     {maximumSamples:128,progressIntervalMilliseconds:100});
   const callGateway=(operation:'ready'|'bootstrap'|'guard'|'progress',tokenSignal:AbortSignal,canonical?:string)=>gateway({version:'2.0',routeKey:'$default',rawPath:'/',rawQueryString:'',isBase64Encoded:false,
    requestContext:{accountId:account,domainName:identity.urlDomain,timeEpoch:Date.now(),http:{method:'POST',path:'/'},authorizer:{iam:{accountId:account,
     userArn:`arn:aws:sts::${account}:assumed-role/adaptive-rho-dev-adaptive-worker/${taskId.split('/').at(-1)}`,userId:identity.roleId+':'+taskId.split('/').at(-1)}}},
    body:JSON.stringify({schemaVersion:operation==='ready'?'14B.adaptive-readiness-request.1':'14B.adaptive-gateway-request.1',campaign,token,dispatchHash:digest(d),operation,...(canonical!==undefined?{canonical}:{})})},lambdaContext,tokenSignal);
   if(collect&&!transport){
    const response=await callGateway('bootstrap',signal);assert.ok(response.bootstrap);
    const bootstrap=JSON.parse(response.bootstrap);assert.equal(bootstrap.session,session);assert.equal(bootstrap.taskId,taskId);
    await writeFile(join(out,`bootstrap-${partition}.json`),response.bootstrap,{flag:'wx'});
    await assert.rejects(callGateway('bootstrap',signal)); // One claim, no second computation.
   }
   let finalHash='',rawSequence=0;
   const workerRuntime={dotnet,dll:worker,workspaceRoot:out,pins:workerPins,endpoint};
   const audit=async(canonical:string,tokenSignal:AbortSignal)=>{tokenSignal.throwIfAborted();await writeFile(join(out,`raw-${partition}-${rawSequence++}.json`),canonical,{flag:'wx'});};
   const ports={localAudit:audit,
     guard:async(tokenSignal:AbortSignal)=>{if(collect){await callGateway('guard',tokenSignal);return;}
      tokenSignal.throwIfAborted();const f=await store.fundingStatus(campaign,tokenSignal);assert.equal(f.funded,true);assert.equal(f.cancelled,false);assert.ok(now()<f.deadline);},
     publish:async(canonical:string,tokenSignal:AbortSignal)=>{try{
      const report=JSON.parse(canonical),seq=report.Progress.Telemetry.Sequence,
       pk=collect?`ADAPTIVE_INBOX#${campaign}#${token}`:`LOCAL_TRUSTED_TELEMETRY#${token}`,sk=collect?`SAMPLE#${String(seq).padStart(3,'0')}`:String(seq);
      if(collect){
       assert.equal((await callGateway('progress',tokenSignal,canonical)).acknowledgedHash,contentHash(Buffer.from(canonical)));
       assert.equal((await callGateway('progress',tokenSignal,canonical)).acknowledgedHash,contentHash(Buffer.from(canonical)));
       if(seq===0){
        const changed=structuredClone(report);changed.Progress.Telemetry.Steps++;
        await assert.rejects(callGateway('progress',tokenSignal,JSON.stringify(changed)));
        // A stale caller snapshot cannot ACK even an exact duplicate after a
        // backing grant cancellation. Restore ONLY this synthetic local fixture.
        const binding={dispatch,snapshot:await store.inspect(campaign,tokenSignal),taskId,maximumSamples:128,progressIntervalMilliseconds:100};
        const setCancelled=(value:boolean)=>db.send(new UpdateCommand({TableName:table,Key:{pk:`ADAPTIVE_CAMPAIGN#${campaign}`,sk:'GRANT'},
         UpdateExpression:'SET cancelled = :value',ExpressionAttributeValues:{':value':value}}));
        await setCancelled(true);
        try{await assert.rejects(inbox.append(binding,canonical,tokenSignal));}finally{await setCancelled(false);}
       }
      }else await db.send(new PutCommand({TableName:table,Item:{pk,sk,canonical,sha256:contentHash(Buffer.from(canonical))},ConditionExpression:'attribute_not_exists(pk)'}),{abortSignal:tokenSignal});
      const reread=(await db.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}),{abortSignal:tokenSignal})).Item!;
      assert.equal(reread.canonical,canonical);reports++;
      await writeFile(join(out,`observation-${partition}-${seq}.json`),canonical,{flag:'wx'});
      const currentSnapshot=await store.inspect(campaign,tokenSignal),current=JSON.parse(currentSnapshot.canonical),observedAt=Date.now();
      if(transport){
       const pass=await observeAdaptiveInbox(store,inboxReader,campaign,0,tokenSignal);
       await writeFile(join(out,`observer-${partition}-${seq}.json`),JSON.stringify(pass),{flag:'wx'});
       if(pass.command){assert.equal(pass.beforeHash,currentSnapshot.digest);
        await writeFile(join(out,`command-${current.Revision}.json`),JSON.stringify({SchemaVersion:'14B.adaptive-request.1',Action:'apply',State:current,Command:pass.command}),{flag:'wx'});}
      }else if(observedAt-current.Telemetry.LastRoundUnixMilliseconds>=100)
       await apply('observe',{ExecutionProfileHash:p.Parameters.ExecutionProfileHash,Observation:{SchemaVersion:'14B.telemetry-round.1',ObservedAtUnixMilliseconds:observedAt,EstimatedCostUsd:0,Reports:[report]}});
      if(report.Progress.Telemetry.Final)finalHash=contentHash(Buffer.from(canonical));
     }catch(e){console.error('LOCAL FIXTURE SINK FAILURE',e);throw e;}
     }};
   let publication:any,collectorS3:S3Client|undefined;
   const result=transport?await(async()=>{
    let resultBytes:Buffer|undefined;const objects=new Map<string,{version:string;bytes:Buffer}>([[d.input.key,{version:d.input.version,bytes:bundle}]]),requests:any[]=[];
    // Real SDK adapter contract, but immutable LOCAL bytes; zero S3 requests.
    const s3={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any,opts:any)=>{
     opts.abortSignal.throwIfAborted();const i=c.input;requests.push({command:c.constructor.name,key:i.Key??i.Prefix,version:i.VersionId??null});
     assert.equal(i.Bucket,runtime.bucket);assert.equal(i.ExpectedBucketOwner,account);
     if(c.constructor.name==='ListObjectsV2Command'){
      assert.equal(i.MaxKeys,2);const matches=[...objects].filter(([key])=>key.startsWith(i.Prefix));assert.ok(matches.length<=1);
      return {IsTruncated:false,KeyCount:matches.length,Contents:matches.map(([Key,value])=>({Key,Size:value.bytes.length}))};
     }
     if(c.constructor.name==='HeadObjectCommand'){const item=objects.get(i.Key)!;assert.ok(item);return {VersionId:item.version,ContentLength:item.bytes.length,ServerSideEncryption:'AES256'};}
     if(c.constructor.name==='PutObjectCommand'){
      assert.equal(i.IfNoneMatch,'*');assert.ok(!objects.has(i.Key));resultBytes=Buffer.from(i.Body);
      assert.equal(i.ChecksumSHA256,Buffer.from(contentHash(resultBytes).slice(7),'hex').toString('base64'));
      const version='local-result-version-'+partition;objects.set(i.Key,{version,bytes:resultBytes});
      await writeFile(join(out,`published-result-${partition}.json`),resultBytes,{flag:'wx'});
      return {VersionId:version,ChecksumSHA256:i.ChecksumSHA256,ServerSideEncryption:'AES256'};
     }
     const stored=objects.get(i.Key)!;assert.ok(stored);assert.equal(i.VersionId,stored.version);
     return {VersionId:stored.version,ContentLength:stored.bytes.length,Body:Readable.from([stored.bytes])};
    }}as unknown as S3Client;collectorS3=s3;
    let httpCalls=0;
    const http=new AdaptiveWorkerHttp({url:`https://${identity.urlDomain}/`,campaign,token,dispatchHash:digest(d)},
     async()=>({accessKeyId:'LOCAL_TEST_ACCESS',secretAccessKey:'local-test-secret',sessionToken:'local-test-token'}),
     (async(url:any,options:any)=>{
      assert.equal(url,`https://${identity.urlDomain}/`);assert.equal(options.redirect,'manual');
      assert.match(options.headers.authorization,/us-east-1\/lambda\/aws4_request/);
      assert.equal(options.headers['x-amz-content-sha256'],contentHash(Buffer.from(options.body)).slice(7));httpCalls++;
      const request=JSON.parse(options.body),s=options.signal as AbortSignal;
      if(request.operation==='progress')await audit(request.canonical,s);
      const response=await callGateway(request.operation,s,request.canonical);
      if(request.operation==='bootstrap'){
       assert.equal(JSON.parse(response.bootstrap!).session,session);
       await writeFile(join(out,`bootstrap-${partition}.json`),response.bootstrap!,{flag:'wx'});
       await assert.rejects(callGateway('bootstrap',s));
      }
      if(request.operation==='progress')await ports.publish(request.canonical,s);
      return new Response(JSON.stringify(response),{headers:{'content-type':'application/json'}});
     })as typeof fetch);
    const finished=await runAdaptiveTransportWorker(workerRuntime,http,()=>new AdaptiveWorkerArtifacts(s3,dispatch),signal);
    assert.ok(resultBytes);publication=finished.result;
    await writeFile(join(out,`transport-${partition}.json`),JSON.stringify({httpCalls,requests,publication,network:'LOCAL_FETCH_AND_S3_PORTS_NO_AWS'}),{flag:'wx'});
    return {result:resultBytes,workspace:finished.workspace,assignmentHash:finished.expectation.assignmentHash};
   })():await runAdaptiveScientificWorker(workerRuntime,{dispatch,session,taskId,input:bundle,progressIntervalMilliseconds:100,maximumSamples:128},ports,signal);
   const expected={dispatch,taskId,assignmentHash:result.assignmentHash,runtimeInventoryHash:digest(workerPins),finalObservationHash:finalHash,resultHash:contentHash(result.result)};
   const proof=verifyAdaptiveResult(bundle,result.result,expected);assert.equal(proof.equationVerified,false);assert.equal(proof.discreteLog,expectedScalar);
   await writeFile(join(out,`result-${partition}.json`),result.result,{flag:'wx'});
   await writeFile(join(out,`expectation-${partition}.json`),JSON.stringify(expected),{flag:'wx'});
   // Deliberate corruption retains a fresh outer hash; inner validation still fails.
   for(const change of [(r:any)=>r.taskId+='foreign',(r:any)=>r.assignmentHash='sha256:'+'0'.repeat(64),
    (r:any)=>r.runtimeInventoryHash='sha256:'+'0'.repeat(64),(r:any)=>r.dispatchHash='sha256:'+'0'.repeat(64),
    (r:any)=>r.files['result.json'].sha256='sha256:'+'0'.repeat(64),(r:any)=>r.finalObservation.sha256='sha256:'+'0'.repeat(64)]){
    const r=JSON.parse(result.result.toString());change(r);const corrupted=Buffer.from(JSON.stringify(r));
    assert.throws(()=>verifyAdaptiveResult(bundle,corrupted,{...expected,resultHash:contentHash(corrupted)}));
   }
   // No success receipt until separate independent mathematics. Actual child exit0
   // alone releases local task capacity but leaves scientific outcome unresolved.
   await apply('stopped',{Token:token,Fence:fence,TaskId:taskId,ExitCode:0});
   if(collect){
    await assert.rejects(callGateway('guard',signal));
    const locator=publication??{key:`adaptive/${campaign}/initial/results/${token}/${expected.resultHash.slice(7)}.json`,version:'synthetic-local-version',sha256:expected.resultHash,bytes:result.result.length};
    const receipt=transport?await collectAdaptiveInboxResult({sessions:store,inbox:inboxReader,receipts,equation,s3:collectorS3!},campaign,token,digest(workerPins),signal):
     await collectAdaptiveResult(store,receipts,equation,bundle,result.result,expected,locator,signal);
    assert.deepEqual(receipt.receipt.result,locator);
    assert.equal(receipt.receipt.assignmentHash,expected.assignmentHash);
    assert.equal(receipt.receipt.finalObservationHash,expected.finalObservationHash);
    assert.equal(receipt.receipt.equation.equationVerified,true);assert.equal(receipt.receipt.equation.discreteLog,expectedScalar);
    const beforeReplay=(await store.inspect(campaign,signal)).digest;
    assert.equal((await collectAdaptiveResult(store,receipts,equation,bundle,result.result,expected,locator,signal)).replayed,true);
    assert.equal((await store.inspect(campaign,signal)).digest,beforeReplay);
    const saved=await receipts.read(campaign,token,signal);assert.ok(saved);accepted.set(token,saved);
    await writeFile(join(out,`acceptance-${partition}.json`),saved,{flag:'wx'});
   }
   proofs.push(proof);
  }
  if(collect)await apply('close',{Succeeded:true,Reason:'independent-local-equation'});
  const end=await store.inspect(campaign,signal),state=JSON.parse(end.canonical);
  assert.equal(end.summary.active,0);assert.equal(end.summary.reserve,injectFailure?300:200);assert.equal(state.Results.length,collect?(injectFailure?3:2):0);
  if(collect){
   const report=await inspectAdaptiveCampaignReport(store,receipts,campaign,signal);assert.equal(report.status,'completed');assert.equal(report.attempts.length,injectFailure?3:2);
   assert.equal(report.attempts.filter((a:any)=>a.outcome==='failed').length,injectFailure?1:0);assert.equal(report.reservedMicroUsd,injectFailure?300:200);
   await writeFile(join(out,'campaign-report.json'),JSON.stringify(report,null,2),{flag:'wx'});
  }
  assert.equal((await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item!.active,0);
  // LOCAL ONLY readback of real worker writes. No scan is granted to AWS workers.
  const dpScopes=new Set<string>();let dpCursor:Record<string,any>|undefined,dpPages=0;
  do{assert(++dpPages<=16);const page=await db.send(new ScanCommand({TableName:'adaptive-rho-dev-distinguished-points',ConsistentRead:true,
   ProjectionExpression:'#s',ExpressionAttributeNames:{'#s':'scope'},ExclusiveStartKey:dpCursor}));
   for(const row of page.Items??[])if(row.scope.startsWith(`adaptive-dp-14B.1|${campaign}|`))dpScopes.add(row.scope);
   dpCursor=page.LastEvaluatedKey;
  }while(dpCursor);
  assert(dpScopes.size>0,'no campaign-namespaced actual DP writes');
  assert([...dpScopes].every(s=>s.includes('|'+experiment+'|')&&s.includes('|dp-shared-14A.1|'+revision+'|')));
  await writeFile(join(out,'dp-namespace-verification.json'),JSON.stringify({schemaVersion:'14B.adaptive-dp-namespace.1',cloud:false,campaign,
   scopeCount:dpScopes.size,scopes:[...dpScopes],legacyFormatUnchanged:true,awsIamEvaluated:false},null,2),{flag:'wx'});
  await writeFile(join(out,'session.json'),end.canonical,{flag:'wx'});
  const sourcePins:Record<string,string>={};for(const name of ['infra/lib/adaptive-worker-process.ts','infra/lib/adaptive-scientific-worker.ts','infra/lib/adaptive-result.ts',
   'infra/scripts/verify-adaptive-worker-local.ts','src/AdaptiveRho.Worker/Program.cs','src/AdaptiveRho.Worker/AdaptiveProgressChannel.cs',
   'src/AdaptiveRho.Worker/DynamoStorageScope.cs','src/AdaptiveRho.Worker/DynamoDistinguishedPointStore.cs',
   'src/AdaptiveRho.Parallel/AdaptiveWorkerAssignment.cs','src/AdaptiveRho.Parallel/ParallelDistinguishedSearch.cs','src/AdaptiveRho.Experiments/DistinguishedPointExperiment.cs',
   'infra/lib/adaptive-result-collector.ts','infra/lib/adaptive-acceptance-store.ts','infra/lib/adaptive-equation-process.ts',
   'infra/lib/adaptive-worker-auth.ts','infra/lib/adaptive-worker-inbox.ts','infra/lib/adaptive-worker-gateway.ts',
   'infra/lib/adaptive-worker-http.ts','infra/lib/adaptive-worker-artifacts.ts','infra/lib/adaptive-worker-host.ts',
   'infra/lib/adaptive-inbox-reader.ts','infra/lib/adaptive-inbox-observer.ts','infra/lib/adaptive-result-discovery.ts',
   ...adaptiveEquationSources.map(n=>'python/'+n)])
    sourcePins[name]=contentHash(await readFile(join(root,name)));
  await writeFile(join(out,'verification.json'),JSON.stringify({status:'PASS_LOCAL_WORKER_PROVENANCE',cloud:false,
   authentication:collect?'SYNTHETIC_IAM_CONTEXT_AND_ECS_ONLY_REAL_DURABLE_INBOX':'LOCAL_TRUSTED_FIXTURE_ONLY',
   transport:transport?'REAL_SIGV4_CLIENT_LOCAL_FETCH_AND_S3_PORTS':'DIRECT_LOCAL_PORTS',
   syntheticFunding:true,controllerPins,workerPins,sourcePins,reports,partitions:2,proofs,active:0,reservedMicroUsd:injectFailure?300:200,
   scienceAcceptance:collect?'INDEPENDENT_BOUNDED_EQUATION_AND_SESSION_ACCEPTANCE':'UNRESOLVED_PENDING_INDEPENDENT_EQUATION',
   equationPins,attempts:injectFailure?3:2,injectedFailures:injectFailure?1:0,sourceBundleSupplied:!!source,negativeMutations:12},null,2),{flag:'wx'});
  console.log(JSON.stringify({out,reports,partitions:2,active:0,status:'PASS_LOCAL_WORKER_PROVENANCE'}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
