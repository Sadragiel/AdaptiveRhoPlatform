/** Runs the exact ZIP bundle bytes with all network traffic confined to
 * a loopback test gateway and a disposable DynamoDB Local instance. */
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {DynamoDBClient,CreateTableCommand,TransactWriteItemsCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,PutCommand} from '@aws-sdk/lib-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {DurableAdmission} from '../lib/durable-execution.js';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {fundLaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {ECSClient} from '@aws-sdk/client-ecs';
import {encodePilotExecutionEnvelope,pilotExecutionShardObjectKey} from '../lib/pilot-execution-envelope.js';
import {reconcileScientificTaskV2} from '../lib/scientific-watchdog-v2.js';
import {decodeFinalizerEventV2} from '../lib/scientific-finalizer-envelope-v2.js';
import {finalizerTransactionSdkV2} from '../lib/scientific-finalizer-transaction-sdk-v2.js';
import {parseStageManifestV2} from '../lib/scientific-stage-inputs-v2.js';
import type {ScientificPilotTimingBindingV2} from '../lib/scientific-pilot-timing-v2.js';
import {scientificStagesV2,scientificWorkKeyV2,type StageArtifactV2} from '../lib/scientific-work-contract-v2.js';
import {scientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {launchFixtureV2} from '../test/scientific-launch-fixture-v2.js';

const account='000000000000',table='adaptive-rho-dev-control-metadata';
const lambda='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-';
const state='arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-scientific-';
const execution='arn:aws:states:us-east-1:'+account+':execution:adaptive-rho-dev-scientific-';
const bucket='adaptive-rho-dev-artifacts-'+account+'-us-east-1';
const cluster='arn:aws:ecs:us-east-1:'+account+':cluster/adaptive-rho-dev-execution';
const deployment=resolve(__dirname,'../..');
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const clock=()=>Math.floor(Date.now()/1000);
const credentials={accessKeyId:'localtest',secretAccessKey:'localtest'};
const role=(suffix:string)=>'arn:aws:iam::'+account+':role/adaptive-rho-dev-scientific-'+suffix+'-v2';

async function main(){
 const [port,receiptFile,extractedDir,output]=process.argv.slice(2);
 assert.equal(process.argv.length,6);assert(/^[1-9][0-9]{1,4}$/.test(port));
 const endpoint='http://127.0.0.1:'+port;
 const latencyMs=Number(process.env.ADAPTIVE_PILOT_WIRE_S3_LATENCY_MS??'0');
 assert(Number.isInteger(latencyMs)&&latencyMs>=0&&latencyMs<=500);
 const manifestPath=process.env.ADAPTIVE_PILOT_WIRE_EXECUTION_MANIFEST;
 const observedManifest=manifestPath?readFileSync(manifestPath):undefined;
 if(observedManifest)assert.equal(contentHash(observedManifest),process.env.ADAPTIVE_PILOT_WIRE_EXECUTION_MANIFEST_SHA256);
 const observedPaths=observedManifest?JSON.parse(observedManifest.toString()).files.map((f:{path:string})=>f.path) as string[]:undefined;
 const preparedPaths=observedPaths?.filter(path=>path.startsWith('prepared/')).map(path=>path.slice('prepared/'.length));
 const preparedFixtureFiles=preparedPaths?.length??(latencyMs?24:0);
 const zipReceipts=JSON.parse(readFileSync(receiptFile,'utf8').replace(/^\uFEFF/,''));
 assert.equal(zipReceipts.results.length,3);
 const fixture=launchFixtureV2(),plan=fixture.plan;
 const id='v2-pilot-wire-'+randomUUID().slice(0,8),configurationHash=plan.configurationHash;
 const parentArn=execution+'v2:wire-fixture',deadline=clock()+15000,rateExpiry=deadline+3600;
 const timing:ScientificPilotTimingBindingV2={version:'14B.pilot-timing.3',timing:{
  campaign:id,configurationHash,unitsPerShard:44,unitSeconds:120,workerSeconds:6000,workerPreparationAndPublicationSeconds:720,
  executionCollectionWaitSeconds:140,executionLaunchWorkflowSeconds:6600,executionWaitSeconds:110,executionObserverSeconds:6800,
  executionParentSeconds:7000,parentSeconds:11800}};
 plan.campaignId=id;plan.pilotTiming=timing;plan.stages.execution.workerSeconds=6000;
 const objects=new Map<string,{bytes:Buffer;version:string}>();
 for(const stage of scientificStagesV2){
  plan.stages[stage].settings=plan.stages[stage].settings.map((ref,index)=>{
   const bytes=Buffer.from(JSON.stringify(stage==='execution'?{schema_version:'pilot-execution-dispatch.1',shard:index}:{partition_index:index}));
   const digest=contentHash(bytes),key=scientificWorkKeyV2(id,configurationHash,stage)+'/settings/'+digest.slice(7);
   objects.set(key,{bytes,version:ref.version_id});
   return {...ref,key,sha256:digest,bytes:bytes.length};
  });
 }
 const planBytes=Buffer.from(JSON.stringify(plan)),sha256=contentHash(planBytes);
 const grant={...fixture.grant,campaignId:id,deadline,rateExpiry,rateId:'local-wire',observerPlan:{
  ...fixture.grant.observerPlan,rateId:'local-wire',rateValidUntil:rateExpiry},
  plan:{key:`scientific-v2/launch-plans/${id}/${sha256.slice(7)}.json`,version:'wire-plan-v1',sha256,bytes:planBytes.length}};
 objects.set(grant.plan.key,{bytes:planBytes,version:grant.plan.version});
 const validator={functionArn:lambda+'validator:1',codeHash:configurationHash};
 const completion={finalizerArn:lambda+'finalizer:2',companionVersionArn:state+'finalizer-companion:3'};
 const profile:ScientificUpstreamProfileV2={schemaVersion:'14B.scientific-upstream-profile.2',account,campaignId:id,configurationHash,
  scopeHash:configurationHash,validator,completion,plan:grant.plan,pilotTiming:timing};

 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials});
 const db=DynamoDBDocumentClient.from(raw),store=new ScientificCampaignStoreV2(db,table,clock);
 const signal=new AbortController().signal;
 const trace:Array<{api:string;status:number;sortKeys?:string[]}>=[], failures:string[]=[];
 const starts=new Map<string,{arn:string;request:any}>(),tasks=new Map<string,any>(),queues:string[]=[];
 const callbacks=new Map<string,StageArtifactV2>(),validatorRequests:string[]=[];
 const originalHttp=http.request,originalHttps=https.request;
 const gateway=http.createServer(async(req,res)=>{
  const header=String(req.headers['x-amz-target']??''),api=header.split('.').at(-1)??'';
  const label=api||String(req.method);
  const reply=(data:any)=>{
   const body=Buffer.from(JSON.stringify(data));res.writeHead(200,{'content-type':'application/x-amz-json-1.0','content-length':body.length});res.end(body);
  };
  try{
   const bodyChunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;assert(size<=2_000_000);bodyChunks.push(chunk);}
   const body=Buffer.concat(bodyChunks);
   const originalHost=req.headers['x-pilot-local-host'];
   const input=body.length&&originalHost!==bucket+'.s3.us-east-1.amazonaws.com'?JSON.parse(body.toString('utf8')):{};
   if(originalHost==='dynamodb.us-east-1.amazonaws.com'){
    assert(['GetItem','TransactWriteItems'].includes(api));
    const sortKeys=api==='GetItem'?[input.Key.sk.S]:input.TransactItems.map((item:any)=>{
     const action=Object.values(item)[0] as any;return (action.Key??action.Item).sk.S;
    });
    const proxy=originalHttp({hostname:'127.0.0.1',port:Number(port),method:'POST',path:'/',headers:{
     authorization:String(req.headers.authorization),'x-amz-date':String(req.headers['x-amz-date']),
     'x-amz-target':header,'content-type':String(req.headers['content-type']),'content-length':body.length}},upstream=>{
      trace.push({api,status:upstream.statusCode??0,sortKeys});
      res.writeHead(upstream.statusCode??500,upstream.headers);upstream.pipe(res);
    });
    proxy.on('error',()=>res.destroy());proxy.end(body);return;
   }
   if(originalHost===bucket+'.s3.us-east-1.amazonaws.com'){
    const uri=new URL(req.url!,'http://127.0.0.1');
    const key=decodeURIComponent(uri.pathname.slice(1)),executionPrefix=scientificWorkKeyV2(id,configurationHash,'execution');
    if(latencyMs&&key.startsWith(executionPrefix+'/objects/'))await new Promise(resolve=>setTimeout(resolve,latencyMs));
    const object=objects.get(key);
    if(req.method==='PUT'){
      const prefix=scientificWorkKeyV2(id,configurationHash,'execution');
      assert(key===prefix+'/manifest.json'||key===prefix+'/objects/'+contentHash(body).slice(7));
      assert.equal(req.headers['if-none-match'],'*');assert(!object,'duplicate immutable publication');
      assert.equal(req.headers['x-amz-checksum-sha256'],Buffer.from(contentHash(body).slice(7),'hex').toString('base64'));
      const version='wire-published-'+String(objects.size);
      objects.set(key,{bytes:body,version});trace.push({api:'PutObjectIfAbsent',status:200});
      res.writeHead(200,{'x-amz-version-id':version});res.end();return;
    }
    assert(req.method==='GET'||req.method==='HEAD');
    if(!object){
     const noList=req.method==='HEAD'&&key===executionPrefix+'/manifest.json';
     const status=noList?403:404;
     trace.push({api:'GetObjectMissing',status});
     res.writeHead(status,{'content-type':'application/xml'});res.end(noList?'<Error><Code>AccessDenied</Code></Error>':'<Error><Code>NoSuchKey</Code></Error>');return;
    }
    if(req.method==='GET')assert.equal(uri.searchParams.get('versionId'),object.version);
    trace.push({api:req.method==='HEAD'?'HeadObject':'GetObjectVersion',status:200});
    res.writeHead(200,{'content-length':object.bytes.length,'x-amz-version-id':object.version});
    res.end(req.method==='HEAD'?undefined:object.bytes);return;
   }
   if(originalHost==='lambda.us-east-1.amazonaws.com'){
    const functions=/^\/2015-03-31\/functions\/(.+)\/invocations$/.exec(req.url??'');
    assert(functions&&decodeURIComponent(functions[1])===validator.functionArn);
    assert.equal(req.headers['x-amz-invocation-type'],'RequestResponse');
    assert.equal(input.code_hash,validator.codeHash);
    const envelopeBytes=Buffer.from(input.contract_base64,'base64');
    assert.equal(input.request_hash,contentHash(envelopeBytes));
    assert(envelopeBytes.byteLength<=65536);
    const envelope=JSON.parse(envelopeBytes.toString()),proofBytes=Buffer.from(envelope.proof_base64,'base64');
    assert.equal(envelope.proof_hash,contentHash(proofBytes));
    if(observedPaths){
     const contract=JSON.parse(Buffer.from(envelope.contract_base64,'base64').toString()),proof=JSON.parse(proofBytes.toString());
     if(contract.stage==='execution'){
      const executionManifest=objects.get(contract.refs.at(-1).key);assert(executionManifest);
      const entries=(JSON.parse(executionManifest.bytes.toString()).files as {path:string;sha256:string}[]);
      assert.deepEqual(entries.map(f=>f.path).sort(),[...observedPaths].sort());
      assert.equal(proof.schema_version,'2.1.0');
      const paths=new Map(entries.map(f=>[f.path,f.sha256]));
      const pairs=[...paths.keys()].sort().map(name=>[name,paths.get(name)]);
      assert.deepEqual(proof.execution_file_inventory,{count:entries.length,sha256:hash(pairs)});
     }else{
      assert.equal(contract.stage,'reduction');assert.equal(proof.schema_version,'2.0.0');
      assert.equal(proof.execution_files,null);
     }
    }
    assert(!validatorRequests.includes(input.request_hash),'duplicate validator request');
    validatorRequests.push(input.request_hash);trace.push({api:'ValidateFixture',status:200});
    const verdict=Buffer.from(JSON.stringify({schema_version:'2.0.0',request_hash:input.request_hash,code_hash:validator.codeHash,verdict:'accepted'}));
    res.writeHead(200,{'content-type':'application/json','content-length':verdict.length,'x-amz-executed-version':'1'});
    res.end(verdict);return;
   }
   switch(api){
   case 'SendTaskSuccess':{
    assert.equal(originalHost,'states.us-east-1.amazonaws.com');
    const artifact=JSON.parse(input.output) as StageArtifactV2;
    assert(['execution','reduction'].includes(artifact.stage)&&!callbacks.has(artifact.stage));
    assert.equal(input.taskToken,'synthetic-local-token-'+artifact.stage);
    callbacks.set(artifact.stage,artifact);reply({});break;
   }
   case 'StartExecution':{
    assert.equal(originalHost,'states.us-east-1.amazonaws.com');
    const opts=JSON.parse(input.input),machine=input.stateMachineArn.split(':')[6];
    assert(['adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'].includes(machine));
    const expected=machine.endsWith('-launch')?grant.workflowArn
      :machine.endsWith('-observer')?grant.observerPlan.workflowVersionArn:completion.companionVersionArn;
    assert.equal(input.stateMachineArn,expected);
    const address=execution+machine.slice('adaptive-rho-dev-scientific-'.length)+':'+input.name;
    const key=machine+':'+opts.stage;assert(!starts.has(key),'duplicate workflow start');
    starts.set(key,{arn:address,request:opts});reply({executionArn:address,startDate:clock()});break;
   }
   case 'SendMessage':
    assert.equal(originalHost,'sqs.us-east-1.amazonaws.com');
    const stage=JSON.parse(input.MessageBody).task_class;
    assert.equal(input.QueueUrl,`https://sqs.us-east-1.amazonaws.com/${account}/adaptive-rho-dev-scientific-v2-${stage}`);
    queues.push(stage);reply({MessageId:'fixture-message',MD5OfMessageBody:createHash('md5').update(input.MessageBody).digest('hex')});break;
   case 'DescribeTaskDefinition':{
    assert.equal(originalHost,'ecs.us-east-1.amazonaws.com');
    const stage=scientificStagesV2.find(s=>plan.stages[s].taskDefinition===input.taskDefinition);assert(stage);
    const family='adaptive-rho-dev-scientific-'+stage;
    reply({taskDefinition:{taskDefinitionArn:input.taskDefinition,family,revision:1,status:'ACTIVE',
     cpu:'1024',memory:'2048',networkMode:'awsvpc',requiresCompatibilities:['FARGATE'],
     runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},taskRoleArn:role(stage),executionRoleArn:role('image-pull'),
     volumes:[{name:'scientific-scratch'}],containerDefinitions:[{name:'worker',essential:true,readonlyRootFilesystem:true,user:'65532:65532',
      image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${plan.stages[stage].imageDigest}`,
      command:[stage==='execution'?'--pilot-execution-v1':'--pilot-python-v1'],stopTimeout:30,
      linuxParameters:{initProcessEnabled:true,capabilities:{drop:['ALL']}},
      logConfiguration:{logDriver:'awslogs',options:{'awslogs-group':'/adaptive-rho/dev/scientific-v2/'+stage,
       'awslogs-region':'us-east-1','awslogs-stream-prefix':'worker',mode:'non-blocking','max-buffer-size':'1m'}},
      mountPoints:[{sourceVolume:'scientific-scratch',containerPath:'/tmp',readOnly:false}]}]}});break;
   }
   case 'RunTask':{
    assert.equal(originalHost,'ecs.us-east-1.amazonaws.com');
    assert.equal(input.cluster,cluster);assert.equal(input.count,1);
    const taskArn=cluster.replace(':cluster/',':task/')+'/'+String(tasks.size+1).padStart(32,'0');
    assert(![...tasks.values()].some(task=>task.startedBy===input.startedBy));
    tasks.set(taskArn,{taskArn,clusterArn:cluster,taskDefinitionArn:input.taskDefinition,startedBy:input.startedBy,tags:input.tags,lastStatus:'RUNNING'});
    reply({tasks:[{taskArn}],failures:[]});break;
   }
   case 'DescribeTasks':
    assert.equal(originalHost,'ecs.us-east-1.amazonaws.com');
    assert.equal(input.cluster,cluster);
    reply({tasks:input.tasks.map((arn:string)=>{assert(tasks.has(arn));return tasks.get(arn);}),failures:[]});break;
   default:throw Error('unsupported service operation '+label);
   }
   trace.push({api,status:200});
  }catch(error){failures.push(label+': '+String((error as Error).message).slice(0,200));trace.push({api:label,status:400});reply({__type:'ValidationException'});}
 });
 await new Promise<void>((ok,reject)=>{gateway.once('error',reject);gateway.listen(0,'127.0.0.1',()=>ok());});
 const address=gateway.address();assert(address&&typeof address!=='string');
 const require=createRequire(__filename);
 const useHttp=(options:any,callback:any)=>{
  assert((options.hostname??options.host)==='127.0.0.1'&&Number(options.port)===Number(port),'unexpected HTTP destination');
  return originalHttp(options,callback);
 };
 const useHttps=(options:any,callback:any)=>{
  const hosts=['dynamodb.us-east-1.amazonaws.com','ecs.us-east-1.amazonaws.com','states.us-east-1.amazonaws.com',
   'sqs.us-east-1.amazonaws.com','lambda.us-east-1.amazonaws.com',bucket+'.s3.us-east-1.amazonaws.com'];
  const host=options.hostname??options.host; assert(hosts.includes(host),'unexpected HTTPS destination');
  return originalHttp({...options,protocol:'http:',hostname:'127.0.0.1',port:address.port,agent:false,
   headers:{...options.headers,'x-pilot-local-host':host}},callback);
 };
 const processEnvironment=process.env;
 process.env={PATH:processEnvironment.PATH,SystemRoot:processEnvironment.SystemRoot,
  AWS_ACCESS_KEY_ID:credentials.accessKeyId,AWS_SECRET_ACCESS_KEY:credentials.secretAccessKey,
  AWS_EC2_METADATA_DISABLED:'true',AWS_REGION:'us-east-1',SCIENTIFIC_UPSTREAM_PROFILE:JSON.stringify(profile),
  SCIENTIFIC_UPSTREAM_PROFILE_HASH:hash(profile),
  SCIENTIFIC_FINALIZER_PINS:JSON.stringify({campaignId:id,configurationHash,pin:validator,scopeHash:configurationHash})};
 (http as any).request=useHttp;(https as any).request=useHttps;
 const steps:string[]=[];
 try{
  await raw.send(new CreateTableCommand({TableName:table,BillingMode:'PAY_PER_REQUEST',
   KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}],
   AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}]}));
  await store.register(id,configurationHash,{version:'14B.campaign.2',region:'us-east-1',environment:'dev',
   maxTaskStarts:8,maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
   stages:Object.fromEntries(scientificStagesV2.map(s=>[s,{imageDigest:configurationHash,taskDeadlineSeconds:plan.stages[s].workerSeconds}])) as any,
   pilotTiming:timing,stopGraceSeconds:30,overheadMicroUsd:460000,maximumMicroUsd:1000000},
   {id:grant.rateId,validUntilEpochSeconds:rateExpiry,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1},deadline);
  await store.fundValidatorGrant(id,configurationHash,{...validator,scopeHash:configurationHash,memoryMiB:2048,timeoutSeconds:60,
   billedInitAllowanceSeconds:30,rateId:grant.rateId,rateValidUntil:rateExpiry,microUsdPerGiBSecond:20,microUsdPerRequest:1,
   otherOverheadMicroUsd:400000,finalizer:{functionArn:completion.finalizerArn,memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,
    maxInvocations:12,workerWindowSeconds:510,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:15}},
   {plan:grant.observerPlan,remainingServicesMicroUsd:200000});
  steps.push('synthetic-pilot-registered-and-validator-funded');
  await fundLaunchAdmissionV2(db,store,grant,signal,clock);await store.bindWorkflow(id,configurationHash,parentArn);
  await new DurableAdmission(db).recordHeartbeat(clock());
  const row=scientificUpstreamRegistryItemV2(profile,{schemaVersion:'14B.scientific-upstream-binding.1',profileHash:hash(profile),
   launch:grant,dispatcher:{dispatcherArn:lambda+'dispatcher:2',observer:{account,campaignId:id,configurationHash,pin:validator,
    scopeHash:configurationHash,observerPlan:grant.observerPlan,availableMicroUsd:200000,completion}}});
  await db.send(new PutCommand({TableName:table,Item:row,ConditionExpression:'attribute_not_exists(pk)'}));
  const refs:StageArtifactV2[]=[];
  for(const stage of scientificStagesV2.slice(0,4)){
   const prefix=scientificWorkKeyV2(id,configurationHash,stage),data=Buffer.from('{}'),digest=contentHash(data),objectKey=prefix+'/objects/'+digest.slice(7);
   objects.set(objectKey,{bytes:data,version:'wire-data-v1'});
   const files=(stage==='training'?['manifest.json','accepted-model.onnx','dataset-metadata.json','v2-training-lineage.json']:['manifest.json'])
    .map(path=>({path,key:objectKey,version_id:'wire-data-v1',sha256:digest,bytes:data.length}));
   const bytes=Buffer.from(JSON.stringify({schema_version:'2.0.0',stage,experiment_id:id,configuration_hash:configurationHash,
    image_digest:configurationHash,dependencies:refs,files}));
   const artifact={stage,experiment_id:id,configuration_hash:configurationHash,key:prefix+'/manifest.json',
    version_id:'wire-manifest-v1',sha256:contentHash(bytes)};
   const accepted={artifact,validatorHash:configurationHash,inputDigest:configurationHash};
   await db.send(new PutCommand({TableName:table,Item:{pk:'SCIENTIFIC_CAMPAIGN#'+id,sk:'STAGE_RESULT#'+stage,
    version:'14B.stage-result.2',canonical:JSON.stringify(accepted),digest:hash(accepted),artifact_canonical:JSON.stringify(artifact)}}));
   objects.set(artifact.key,{bytes,version:artifact.version_id});refs.push(artifact);
  }
  const handlers=Object.fromEntries(zipReceipts.results.map((zip:any)=>{
   assert(['dispatcher','controller','observer'].includes(zip.kind));
   const manifest=JSON.parse(readFileSync(join(deployment,zip.directory,'manifest.json'),'utf8')),asset=manifest.builds[0];
   assert.equal(contentHash(readFileSync(join(deployment,zip.directory,asset.zip))),zip.sha256);
   const entry=join(extractedDir,zip.kind,'index.js');
   assert.equal(contentHash(readFileSync(entry)),'sha256:'+asset.bundleSha256);
   return [zip.kind,require(entry).handler];
  }));
  const context=(arn:string)=>({functionVersion:arn.split(':').at(-1),invokedFunctionArn:arn,getRemainingTimeInMillis:()=>30000});
  await handlers.dispatcher({enteredTime:new Date().toISOString(),executionArn:parentArn,work:{
    schema_version:'2.0.0',task_class:'execution',experiment_id:id,configuration_hash:configurationHash,
    dependencies:refs,task_token:'synthetic-local-token-execution'}},context(lambda+'dispatcher:2'));
  steps.push('execution-dispatcher-started-observer-and-controller-workflows');
  const started=starts.get('adaptive-rho-dev-scientific-launch:execution');assert(started);
  const launch=(index:number)=>handlers.controller({request:started.request,operation:'launch',index,launchExecutionArn:started.arn},context(grant.controllerArn));
  for(const index of [0,1])assert.deepEqual(await launch(index),{status:'LAUNCHED'});
  steps.push('execution-controller-attached-two-version-pinned-tasks');
  await assert.rejects(launch(1));assert.equal(tasks.size,2);
  const active=await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}));
  assert.equal(active.Item?.active,2);assert.deepEqual(queues,['execution']);assert.equal(starts.size,2);
  const observer=starts.get('adaptive-rho-dev-scientific-observer:execution');assert(observer);
  const observe=(attempt:number)=>handlers.observer({request:observer.request,attempt},context(grant.observerPlan.functionArn));
  const collect=(index:number)=>handlers.controller({request:started.request,operation:'collect',index,launchExecutionArn:started.arn},context(grant.controllerArn));
  assert.deepEqual(await observe(0),{status:'PENDING'});
  assert.deepEqual(await collect(0),{status:'PENDING'});
  steps.push('compiled-observer-and-collector-waited-for-running-tasks');
  const owners=(await store.inspect(id)).state.attempts;
  assert.equal(owners.length,2);
  const version='wire-worker-v1',prefix=scientificWorkKeyV2(id,configurationHash,'execution');
  function storeObject(bytes:Buffer,shard?:0|1){
   const sha256=contentHash(bytes),key=shard===undefined?prefix+'/objects/'+sha256.slice(7)
    :pilotExecutionShardObjectKey({campaign:id,configurationHash,shard},sha256);
   assert(!objects.has(key),'fixture attempted a duplicate object put');
   objects.set(key,{bytes,version});return {key,version_id:version,sha256,bytes:bytes.length};
  }
  for(const [shard,owner] of owners.entries()){
   assert(shard===0||shard===1);assert(owner.taskArn&&tasks.has(owner.taskArn));
   const task=tasks.get(owner.taskArn);assert.equal(owner.id,'execution-'+shard);
   await store.claimWorker(started.request.body,'execution',owner.id,task.taskArn);
   const preparedFiles=preparedPaths??['primary/series-plan.json','ablations/series-plan.json',
    ...Array.from({length:preparedFixtureFiles},(_,i)=>'primary/extra-'+i+'.json')];
   const resultsPath=`shards/pilot-shard-${shard}-results.json`;
   const files=[...preparedFiles,resultsPath].map(path=>({
    path,...storeObject(Buffer.from(JSON.stringify(path===resultsPath
      ?Array.from({length:44},(_,i)=>({unit_id:'wire-'+shard+'-'+i})):{wire_fixture:path})),shard)
   }));
   const report=encodePilotExecutionEnvelope({campaign:id,configurationHash,attempt:owner.id,taskArn:task.taskArn,shard},
    configurationHash,plan.stages.execution.settings[shard].sha256,files,true);
   await store.recordExecutionReport(started.request.body,owner.id,task.taskArn,storeObject(report));
   tasks.set(task.taskArn,{...task,lastStatus:'STOPPED',containers:[{name:'worker',lastStatus:'STOPPED',exitCode:0}]});
  }
  assert.deepEqual(await observe(1),{status:'PENDING'});
  const ecs=new ECSClient({region:'us-east-1',maxAttempts:1,credentials});
  try{
   for(const owner of owners)assert.equal(await reconcileScientificTaskV2(ecs,store,id,owner.id,clock()),'STOPPED');
  }finally{ecs.destroy();}
  assert.equal((await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item?.active,0);
  steps.push('watchdog-confirmed-stops-and-released-both-slots');
  const beforeReadyTrace=trace.length;
  assert.deepEqual(await observe(2),{status:'PENDING'});
  assert(!trace.slice(beforeReadyTrace).some(event=>event.api==='HeadObject'||event.api==='GetObjectMissing'));
  steps.push('stopped-workers-without-durable-aggregate-returned-pending-without-s3-head');
  const collectingAt=performance.now();
  assert.deepEqual(await collect(1),{status:'PUBLISHED'});
  const collectionMilliseconds=Math.round(performance.now()-collectingAt);
  assert(collectionMilliseconds<25000,'fixture collection exceeds pre-abort margin');
  const aggregate=objects.get(prefix+'/manifest.json');assert(aggregate);
  const ready=(await db.send(new GetCommand({TableName:table,Key:{pk:'SCIENTIFIC_CAMPAIGN#'+id,sk:'AGGREGATE_READY#execution'},ConsistentRead:true}))).Item;
  assert(ready);
  assert.equal(JSON.parse(ready.canonical).artifact.version_id,aggregate.version);
  assert.equal(JSON.parse(ready.canonical).artifact.sha256,contentHash(aggregate.bytes));
  assert.deepEqual(await observe(3),{status:'STARTED'});
  assert(starts.has('adaptive-rho-dev-scientific-finalizer-companion:execution'));
  assert.equal(starts.size,3);
  steps.push('compiled-collector-published-and-observer-started-exact-finalizer-companion');

  const certifiedFinalizer=JSON.parse(readFileSync(resolve(receiptFile,'../commissioning-guarded-lambda-zips.json'),'utf8')).finalizer;
  assert.equal(contentHash(readFileSync(join(deployment,certifiedFinalizer.zip))),certifiedFinalizer.sha256);
  const entry=join(extractedDir,'finalizer','index.js'), finalizer=require(entry).handler;
  const finalizerMilliseconds:Partial<Record<'execution'|'reduction',number>>={};
  const finalize=async(stage:'execution'|'reduction')=>{
   const record=starts.get('adaptive-rho-dev-scientific-finalizer-companion:'+stage);assert(record);
   const request=record.request;
   const payload=decodeFinalizerEventV2(request.envelope);
   await raw.send(new TransactWriteItemsCommand(finalizerTransactionSdkV2({campaignId:id,configurationHash,stage,
    mode:'initial',grantHash:request.grantHash,functionArn:completion.finalizerArn,payload,deadline:request.deadline},clock())));
   const began=performance.now();
   const outcome=await finalizer(request.envelope,context(completion.finalizerArn));
   finalizerMilliseconds[stage]=Math.round(performance.now()-began);
   assert.equal(outcome.outcome,'completed');
   assert.equal(outcome.request_hash,contentHash(payload));
   assert.deepEqual((await store.completed(id,stage)),callbacks.get(stage));
   await assert.rejects(finalizer(request.envelope,context(completion.finalizerArn)));
  };
  await finalize('execution');
  const executionResult=callbacks.get('execution');assert(executionResult);
  assert.equal(executionResult.sha256,contentHash(aggregate.bytes));refs.push(executionResult);
  steps.push('compiled-finalizer-accepted-execution-and-sent-one-callback');

  await handlers.dispatcher({enteredTime:new Date().toISOString(),executionArn:parentArn,work:{
    schema_version:'2.0.0',task_class:'reduction',experiment_id:id,configuration_hash:configurationHash,
    dependencies:refs,task_token:'synthetic-local-token-reduction'}},context(lambda+'dispatcher:2'));
  const reductionLaunch=starts.get('adaptive-rho-dev-scientific-launch:reduction');
  const reductionObserver=starts.get('adaptive-rho-dev-scientific-observer:reduction');
  assert(reductionLaunch&&reductionObserver);
  assert.deepEqual(await handlers.controller({request:reductionLaunch.request,operation:'launch',index:0,
   launchExecutionArn:reductionLaunch.arn},context(grant.controllerArn)),{status:'LAUNCHED'});
  const reductionOwner=(await store.inspect(id)).state.attempts.find(owner=>owner.stage==='reduction');
  assert(reductionOwner?.taskArn);
  const reductionTask=tasks.get(reductionOwner.taskArn);
  await store.claimWorker(reductionLaunch.request.body,'reduction',reductionOwner.id,reductionOwner.taskArn);
  const reductionPrefix=scientificWorkKeyV2(id,configurationHash,'reduction');
  const reductionFiles=['manifest.json','report.json','pilot-stage-receipt.json'].map(path=>{
   const bytes=Buffer.from(JSON.stringify({fixture:path})),digest=contentHash(bytes);
   const key=reductionPrefix+'/objects/'+digest.slice(7);
   objects.set(key,{bytes,version});
   return {path,key,version_id:version,sha256:digest,bytes:bytes.length};
  });
  const reductionBytes=Buffer.from(JSON.stringify({schema_version:'2.0.0',stage:'reduction',experiment_id:id,
   configuration_hash:configurationHash,image_digest:configurationHash,dependencies:refs,files:reductionFiles}));
  objects.set(reductionPrefix+'/manifest.json',{bytes:reductionBytes,version});
  tasks.set(reductionTask.taskArn,{...reductionTask,lastStatus:'STOPPED',containers:[{name:'worker',lastStatus:'STOPPED',exitCode:0}]});
  const reductionEcs=new ECSClient({region:'us-east-1',maxAttempts:1,credentials});
  try{assert.equal(await reconcileScientificTaskV2(reductionEcs,store,id,reductionOwner.id,clock()),'STOPPED');}
  finally{reductionEcs.destroy();}
  assert.deepEqual(await handlers.observer({request:reductionObserver.request,attempt:0},context(grant.observerPlan.functionArn)),{status:'STARTED'});
  await finalize('reduction');
  steps.push('compiled-reduction-path-launched-validated-and-sent-one-callback');
  const reductionResult=callbacks.get('reduction');assert(reductionResult);
  const parsedReduction=parseStageManifestV2(reductionBytes,reductionResult,configurationHash,refs);
  assert.equal(parsedReduction.files.length,3);
  assert.equal((await db.send(new GetCommand({TableName:table,Key:{pk:'EXECUTION_GLOBAL',sk:'CAPACITY'},ConsistentRead:true}))).Item?.active,0);
  assert.deepEqual(failures,[]);
  assert.equal(trace.filter(t=>t.api==='RunTask').length,3);
  assert.equal(validatorRequests.length,2);
  assert.equal(callbacks.size,2);
  assert.deepEqual(queues,['execution','reduction']);
  mkdirSync(resolve(output,'..'),{recursive:true});
  writeFileSync(output,JSON.stringify({scope:'registered ZIP stage 5–6 wire replay including two execution tasks, collection, watchdog and distinct callbacks',awsCalls:0,
   status:'PASS',durableLocal:true,syntheticUpstream:true,syntheticWorkersAndValidator:true,latencyMs,preparedFixtureFiles,collectionMilliseconds,finalizerMilliseconds,
   executionManifestPathCount:JSON.parse(aggregate.bytes.toString()).files.length,
   observedManifestHash:observedManifest?contentHash(observedManifest):null,steps,trace,finalizerSha256:certifiedFinalizer.sha256,bundles:zipReceipts.results.map((z:any)=>({kind:z.kind,sha256:z.sha256}))},null,2),{flag:'wx'});
 }catch(error){
  console.error(JSON.stringify({steps,failures,recent:trace.slice(-24),awsCalls:0}));
  throw error;
 }finally{
  (http as any).request=originalHttp;(https as any).request=originalHttps;process.env=processEnvironment;
  raw.destroy();gateway.closeAllConnections();gateway.close();
 }
}
main().catch(error=>{console.error((error as Error).message);process.exitCode=1;});
