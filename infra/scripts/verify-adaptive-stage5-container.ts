/** Runs inside the rebuilt host image with access only to a DynamoDB Local
 * loopback namespace. Uses the installed host bundle and actual .NET/Python
 * runtimes. S3, ECS and Step Functions are test transports. */
import assert from 'node:assert/strict';
import Module from 'node:module';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {DynamoDBClient, CreateTableCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand} from '@aws-sdk/lib-dynamodb';
import {runAdaptiveTransportWorker} from '../lib/adaptive-worker-host.js';
import {AdaptiveWorkerArtifacts} from '../lib/adaptive-worker-artifacts.js';
import {adaptiveProgressAcknowledgement} from '../lib/adaptive-result-publication.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveWorkerEvidenceHashes,adaptiveDpIam} from '../lib/adaptive-dp-iam.js';
import {adaptiveOperationalIam} from '../lib/adaptive-operational-iam.js';
import type {AdaptiveLaunchEnvelope} from '../lib/adaptive-launch-coordinator.js';
import type {AdaptiveScientificPreparation} from '../lib/adaptive-scientific-preparation.js';
import type {AdaptiveCompletionProfile} from '../lib/adaptive-completion-host.js';
import type {CampaignEnvelopeV2} from '../lib/scientific-campaign-v2.js';

const encode = JSON.stringify;
const sha = (text: string | Uint8Array) => contentHash(typeof text==='string'?Buffer.from(text):text);
const hash = (value: unknown) => sha(encode(value));
const pin = (c: string) => 'sha256:' + c.repeat(64);
const table = 'adaptive-rho-dev-control-metadata';
const account = '000000000000', region = 'us-east-1';
const endpoint = 'http://127.0.0.1:8000';
const bucket = `adaptive-rho-dev-artifacts-${account}-${region}`;
const stages = ['generation','evaluation','training','selection','execution','reduction'] as const;
const arn = (service: string, tail: string) => `arn:aws:${service}:${region}:${account}:${tail}`;
const clock = () => Math.floor(Date.now()/1000);
const signal = AbortSignal.timeout(180_000);

/** Local DDB has no IAM. Fence the actual C# client's wire requests using the
 * generated worker policy before forwarding to DynamoDB Local. */
async function dpPolicyProxy(policy:ReturnType<typeof adaptiveDpIam>){
  const [prefix,suffix]=policy.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'][0].split('*');
  const seen={allowed:0,denied:0};
  const server=createServer(async(request,reject)=>{
    try{
      let body='';
      for await(const chunk of request){body+=chunk;assert(Buffer.byteLength(body)<=65536);}
      const input=JSON.parse(body),scope=(input.Item??input.Key)?.scope?.S;
      const operation=String(request.headers['x-amz-target']).split('.').at(-1);
      assert.equal(request.method,'POST');assert.equal(input.TableName,'adaptive-rho-dev-distinguished-points');
      assert(operation&&policy.Action.includes('dynamodb:'+operation));
      if(typeof scope!=='string'||!scope.startsWith(prefix)||!scope.endsWith(suffix)){
        seen.denied++;
        reject.writeHead(400,{'content-type':'application/x-amz-json-1.0'});
        reject.end(JSON.stringify({__type:'AccessDeniedException',message:'Local partition-key policy denied'}));
        return;
      }
      const response=await fetch(endpoint,{method:'POST',body,headers:{'x-amz-target':String(request.headers['x-amz-target']),
        'content-type':'application/x-amz-json-1.0',authorization:String(request.headers.authorization)},signal});
      seen.allowed++;
      reject.writeHead(response.status,{'content-type':'application/x-amz-json-1.0'});
      reject.end(Buffer.from(await response.arrayBuffer()));
    }catch{reject.writeHead(500);reject.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {endpoint:`http://127.0.0.1:${(server.address() as AddressInfo).port}`,seen,close:()=>server.close()};
}

async function loadInstalledBundle() {
  const path = '/app/host.cjs';
  const source = await readFile(path,'utf8');
  assert.equal(sha(source),process.argv[2],'exact installed host bundle required');
  const entry = '\nmain().then(';
  const point = source.indexOf(entry);
  assert(point>0 && point===source.lastIndexOf(entry));
  const exposed = ['AdaptiveVersionedObjects','AdaptiveRuntimeRegistry','AdaptiveSessionStore',
    'ScientificCampaignStoreV2','installedAdaptiveHostRuntime','prepareAdaptiveScientificCampaign',
    'adaptiveParentRegistrationIdentityHash','boundAdaptiveLaunch','adaptiveControllerCompletionWorkflow',
    'adaptiveWatchdogHostTick','preRegistryWatchdogTick','boundedAdaptiveLaunchClient',
    'adaptiveLaunchObjectLimits','composeAdaptiveCompletion','propagateRegisteredParentStop',
    'registeredAdaptiveDispatch','boundedRegisteredClient','composeAdaptiveController','composeAdaptiveGateway'];
  const evaluate = new Module(path) as unknown as {filename:string;exports:any;_compile(s:string,p:string):void};
  evaluate.filename=path;
  // Only suppress the CLI entry and expose the exact installed definitions.
  evaluate._compile(source.slice(0,point)+`\nmodule.exports={${exposed.join(',')}};\n`,path);
  return evaluate.exports;
}

async function loadInstalledWorkerRunner():Promise<typeof runAdaptiveTransportWorker> {
  const pin=process.env.ADAPTIVE_STAGE5_WORKER_BUNDLE_HASH;
  if(pin===undefined)return runAdaptiveTransportWorker;
  const path='/qa/worker.cjs',source=await readFile(path,'utf8');
  assert.equal(sha(source),pin,'exact installed worker bundle required');
  const entry='\nvar stop = new AbortController();',point=source.indexOf(entry);
  assert(point>0&&point===source.lastIndexOf(entry));
  const evaluate=new Module(path) as unknown as {filename:string;exports:typeof runAdaptiveTransportWorker;_compile(s:string,p:string):void};
  evaluate.filename=path;
  evaluate._compile(source.slice(0,point)+'\nmodule.exports=runAdaptiveTransportWorker;\n',path);
  return evaluate.exports;
}

async function main(){
  assert.equal(process.argv.length,4);
  const fixtureBytes=await readFile('/qa/fixture.json');
  assert.equal(sha(fixtureBytes),process.argv[3]);
  const f=JSON.parse(fixtureBytes.toString());
  assert.equal(f.schemaVersion,'LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1');
  assert.equal(Object.keys(f.objects).length,287);
  assert.deepEqual(f.refs.map((r:any)=>r.stage),stages.slice(0,4));
  const campaign=f.campaign, child='adaptive-stage5-offline', parentPk='SCIENTIFIC_CAMPAIGN#'+campaign;
  const launchArn=arn('lambda','function:adaptive-rho-dev-adaptive-launch:1');
  const completionVersion=process.env.ADAPTIVE_STAGE5_PROJECTED_COMPLETION_VERSION??'1';
  const verificationOperation=process.env.ADAPTIVE_STAGE5_PARENT_VERIFY_OPERATION??'verify-adaptive-pair';
  assert.match(completionVersion,/^[1-9][0-9]{0,8}$/);
  assert.equal(verificationOperation,'verify-adaptive-pair');
  const completionArn=arn('lambda','function:adaptive-rho-dev-adaptive-completion:'+completionVersion);
  const parentExecution=arn('states',`execution:adaptive-rho-dev-scientific-v2:${campaign}`);
  const controllerArn=arn('states','stateMachine:adaptive-rho-dev-adaptive-controller:1');
  const host=await loadInstalledBundle(), runtime=await host.installedAdaptiveHostRuntime();
  const workerDir='/qa/worker';
  const workerPins:Record<string,string>={};
  for(const name of (await readdir(workerDir)).filter(n=>/\.(dll|deps.json|runtimeconfig.json)$/.test(n)).sort())
    workerPins[name]=sha(await readFile(join(workerDir,name)));
  const workerRuntime={cluster:arn('ecs','cluster/adaptive-rho-dev-execution'),
      taskDefinition:arn('ecs','task-definition/adaptive-rho-dev-adaptive-execution:1'),
      imageDigest:pin('b'),codeRevision:'b'.repeat(40),workerDllSha256:workerPins['AdaptiveRho.Worker.dll'],
      taskRole:arn('iam','role/adaptive-rho-dev-adaptive-worker'),executionRole:arn('iam','role/adaptive-rho-dev-adaptive-task-execution')
        .replace('iam:us-east-1:','iam::'),subnetIds:['subnet-12345678'],securityGroupId:'sg-12345678',
      bucket,taskSeconds:120,stopGraceSeconds:30};
  workerRuntime.taskRole=workerRuntime.taskRole.replace('iam:us-east-1:','iam::');
  const workerEvidencePath=process.env.ADAPTIVE_DP_REPLAY_EVIDENCE;
  let workerHashes:ReturnType<typeof adaptiveWorkerEvidenceHashes>|undefined;
  if(workerEvidencePath){
    assert.equal(workerEvidencePath,'/qa/worker-assembly-evidence.json');
    const evidence=JSON.parse(await readFile(workerEvidencePath,'utf8'));
    assert.deepEqual(evidence.manifest.pins,workerPins);
    workerRuntime.imageDigest=evidence.imageDigest;
    workerHashes=adaptiveWorkerEvidenceHashes(evidence,workerRuntime);
  }
  const projectedInventoryHash=process.env.ADAPTIVE_STAGE5_PROJECTED_INVENTORY_HASH;
  const testInventoryHash=process.env.ADAPTIVE_STAGE5_TEST_INVENTORY_HASH;
  if(projectedInventoryHash!==undefined){
    assert(!testInventoryHash,'projected and intentionally invalid replay pins are mutually exclusive');
    assert(workerHashes,'projected replay requires the exact worker evidence');
    assert.equal(projectedInventoryHash,workerHashes.runtimeInventoryHash,'projected runtime inventory differs from installed worker');
  }
  const runtimeInventoryHash=projectedInventoryHash??testInventoryHash??workerHashes?.runtimeInventoryHash??hash(workerPins);
  const raw=new DynamoDBClient({endpoint,region,maxAttempts:1,
    credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'},
    requestHandler:{connectionTimeout:1000,requestTimeout:5000}});
  const db=DynamoDBDocumentClient.from(raw);
  const create=(name:string,keys:[string,string])=>raw.send(new CreateTableCommand({
    TableName:name,BillingMode:'PAY_PER_REQUEST',
    KeySchema:keys.map((AttributeName,i)=>({AttributeName,KeyType:i===0?'HASH':'RANGE'})),
    AttributeDefinitions:keys.map(AttributeName=>({AttributeName,AttributeType:'S'})),
  }));
  const get=async(pk:string,sk:string)=>(await db.send(new GetCommand({TableName:table,Key:{pk,sk},ConsistentRead:true}))).Item!;
  const sendPut=(Item:Record<string,unknown>)=>db.send(new PutCommand({TableName:table,Item,ConditionExpression:'attribute_not_exists(pk)'}));
  const versions=new Map<string,Buffer>(Object.entries<string>(f.objects).map(([k,v])=>[k,Buffer.from(v,'base64')]));
  const current=new Map<string,string>();
  const targets=new Map<string,any>();
  let phase='launch', callbacks=0, starts=0, watchdogTicks=0;
  let callbackOutput:any, startWork:any;
  const trace:Record<string,Record<string,number>>={};
  const count=(kind:string)=>{const row=trace[phase]??={};row[kind]=(row[kind]??0)+1;};
  const denied=()=>Object.assign(Error('S3 stub denies absence HEAD without ListBucket'),{name:'AccessDenied',$metadata:{httpStatusCode:403}});
  const s3={config:{region:async()=>region,maxAttempts:async()=>1},send:async({input}:any)=>{
    assert.equal(input.Bucket,bucket);
    assert.equal(input.ExpectedBucketOwner,account);
    const key=input.Key;
    assert.equal(input.Prefix,undefined,'result collection must never list the bucket');
    if(input.Body){
      count('conditionalPut');assert.equal(input.IfNoneMatch,'*');assert.equal(input.ServerSideEncryption,'AES256');
      if(current.has(key))throw Object.assign(Error('exists'),{name:'PreconditionFailed',$metadata:{httpStatusCode:412}});
      const body=Buffer.from(input.Body),version=`offline-${current.size+1}`;
      assert.equal(input.ChecksumSHA256,Buffer.from(sha(body).slice(7),'hex').toString('base64'));
      current.set(key,version);versions.set(encode([key,version]),body);
      return {VersionId:version,ServerSideEncryption:'AES256',ChecksumSHA256:input.ChecksumSHA256};
    }
    if(!input.VersionId){
      assert(!key.includes('/results/'),'result collection must never read current object metadata');
      count('head');const version=current.get(key);if(!version)throw denied();
      return {VersionId:version,ContentLength:versions.get(encode([key,version]))!.length,ServerSideEncryption:'AES256'};
    }
    count(key.startsWith('jobs/v2/')&&stages.slice(0,4).includes(key.split('/')[2])?'upstreamGet':'otherGet');
    const bytes=versions.get(encode([key,input.VersionId]));
    assert(bytes,`exact test object absent: ${key}`);
    return {Body:Readable.from([bytes]),VersionId:input.VersionId,ContentLength:bytes.length,ServerSideEncryption:'AES256'};
  }};
  const ecs={config:s3.config,send:async({input}:any)=>{
    if(input.tasks){
      assert.equal(input.tasks.length,1);
      const task=targets.get(input.tasks[0]);assert(task,'unexpected DescribeTasks');
      return {tasks:[task],failures:[]};
    }
    if(input.taskDefinition&&!input.startedBy){
      return {taskDefinition:{taskDefinitionArn:workerRuntime.taskDefinition,status:'ACTIVE',cpu:'1024',memory:'2048',
        networkMode:'awsvpc',taskRoleArn:workerRuntime.taskRole,executionRoleArn:workerRuntime.executionRole,
        runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
        containerDefinitions:[{name:'worker',essential:true,image:account+'.dkr.ecr.'+region+'.amazonaws.com/adaptive-rho-dev-workers@'+workerRuntime.imageDigest}]}};
    }
    if(input.taskDefinition&&input.startedBy){
      assert.equal(input.taskDefinition,workerRuntime.taskDefinition);assert.equal(input.count,1);
      assert.equal(input.clientToken,input.startedBy);assert.equal(input.launchType,'FARGATE');
      const taskArn=workerRuntime.cluster.replace(':cluster/',':task/')+'/'+String(targets.size+1).repeat(32);
      const task={taskArn,taskDefinitionArn:workerRuntime.taskDefinition,clusterArn:workerRuntime.cluster,
        startedBy:input.startedBy,createdAt:new Date(clock()*1000),lastStatus:'RUNNING',desiredStatus:'RUNNING',
        cpu:'1024',memory:'2048',launchType:'FARGATE',tags:input.tags,
        containers:[{name:'worker',imageDigest:workerRuntime.imageDigest,lastStatus:'RUNNING'}]};
      targets.set(taskArn,task);
      return {tasks:[task],failures:[]};
    }
    assert(input.cluster && input.desiredStatus);
    return {taskArns:[...targets.values()].filter(t=>t.desiredStatus===input.desiredStatus).map(t=>t.taskArn)};
  }};
  const token='offline-stage5-task-token';
  const sfn={config:s3.config,send:async({input}:any)=>{
    assert.equal(input.taskToken,token);
    assert.equal(++callbacks,1);
    callbackOutput=JSON.parse(input.output);
    return {};
  }};

  let dp:Awaited<ReturnType<typeof dpPolicyProxy>>|undefined;
  try {
    await create(table,['pk','sk']);
    await create('adaptive-rho-dev-distinguished-points',['scope','point']);
    const now=clock(), deadline=now+1800, parent=new host.ScientificCampaignStoreV2(db,table);
    const image=pin('a');
    const rate={id:'offline-review-rate',validUntilEpochSeconds:deadline+3600,cpuMicroUsdPerSecond:1,memoryMicroUsdPerGiBSecond:1,ipv4MicroUsdPerSecond:1};
    const campaignEnvelope:CampaignEnvelopeV2={version:'14B.campaign.2',region,environment:'dev',maxTaskStarts:8,
      maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,
      stages:Object.fromEntries(stages.map(s=>[s,{imageDigest:f.images[s]??image,taskDeadlineSeconds:60}])) as CampaignEnvelopeV2['stages'],
      stopGraceSeconds:30,overheadMicroUsd:1000,maximumMicroUsd:1_000_000};
    await parent.register(campaign,f.configurationHash,campaignEnvelope,rate,deadline);
    await parent.bindWorkflow(campaign,f.configurationHash,parentExecution);
    for(const ref of f.refs){
      const canonical=encode({artifact:ref,inputDigest:image,validatorHash:image});
      await sendPut({pk:parentPk,sk:'STAGE_RESULT#'+ref.stage,version:'14B.stage-result.2',canonical,
        digest:sha(canonical),artifact_canonical:encode(ref)});
    }
    await sendPut({pk:'EXECUTION_GLOBAL',sk:'CAPACITY',active:0});
    const snapshot=await parent.inspect(campaign);
    const specification:AdaptiveScientificPreparation={campaign:child,deadline,runtime:workerRuntime,
      runtimeInventoryHash,validatorSourceHash:runtime.equation.sourceHash,
      controller:{functionVersion:'1',executionName:child},
      gateway:{roleId:'AROA'+'A'.repeat(17),functionVersion:'1',urlDomain:'fixture.lambda-url.us-east-1.on.aws'},
      watchdog:{functionVersion:'1',existingCampaigns:[]},maximumTicks:8,maximumSamples:64,progressIntervalMilliseconds:2000,
      cost:{evidenceHash:image,fixedMicroUsd:70000,perTickMicroUsd:100,perStartMicroUsd:1000,maximumMicroUsd:100000},
      scheduler:{intervalSeconds:2,taskTimeoutSeconds:30,workflowTimeoutSeconds:500},
      initial:{logicalPartitions:2,maximumWorkers:2,maximumStarts:4,workerCount:1,
        batchSize:16,taskAllocation:2,restartLimit:3,bounds:{MaximumWorkers:2},
        telemetryPolicy:{MinimumWindowMilliseconds:1000,MaximumAgeMilliseconds:4000,AlignmentToleranceMilliseconds:500}}};
    const options={policy:'multi_criteria' as const,codeRevision:workerRuntime.codeRevision,
      settings:{walk_count:64,distinguished_bits:3,max_segment_steps:1024}};
    const work={schema_version:'2.0.0',task_class:'execution',experiment_id:campaign,configuration_hash:f.configurationHash,
      dependencies:f.refs,task_token:token};
    const body=encode(work);
    const parentPorts={campaign:parent,completed:parent.completed.bind(parent)};
    const preview=await host.prepareAdaptiveScientificCampaign(body,options,specification,{...parentPorts,
      read:async(k:string,v:string)=>{const b=versions.get(encode([k,v]));assert(b);return Buffer.from(b);}},runtime.controller,signal,clock);
    const controller=JSON.parse(preview.artifacts['controller-scope.json']);
    const definition=encode(host.adaptiveControllerCompletionWorkflow(controller,JSON.parse(preview.manifest).controllerHash,
      specification.scheduler,{functionArn:completionArn,parentCampaign:campaign,timeoutSeconds:120}).definition);
    const envelope:AdaptiveLaunchEnvelope={schemaVersion:'14B.adaptive-launch-envelope.1',
      profile:{schemaVersion:'14B.adaptive-registry-profile.1',parentCampaign:campaign,adaptiveCampaign:child,
        runtime:workerRuntime,runtimeInventoryHash:specification.runtimeInventoryHash,validatorSourceHash:runtime.equation.sourceHash,
        executionEnvironment:'aws',controller:specification.controller,gateway:specification.gateway,watchdog:{functionVersion:'1'}},
      configurationHash:f.configurationHash,parentRegistrationIdentityHash:host.adaptiveParentRegistrationIdentityHash(snapshot.registration),
      producerImageDigest:image,parentWorkflowExecutionArn:parentExecution,invokerArn:launchArn,controllerWorkflowArn:controllerArn,
      controllerWorkflowHash:sha(definition),completionFunctionArn:completionArn,completionTimeoutSeconds:120,specification,options,
      budget:{schemaVersion:'14B.adaptive-admission-budget.1',evidenceHash:image,windowStart:now,deadline,rates:rate,
        lambdaGiBSecondMicroUsd:1,lambdaRequestMicroUsd:1,transitionMicroUsd:1,maximumTransitions:36,
        lambdas:{controller:{calls:8,memoryMiB:512,timeoutSeconds:30,initializationSeconds:1},
          gateway:{calls:560,memoryMiB:512,timeoutSeconds:15,initializationSeconds:1},
          watchdog:{calls:64,memoryMiB:512,timeoutSeconds:55,initializationSeconds:1},
          completion:{calls:2,memoryMiB:512,timeoutSeconds:120,initializationSeconds:1},
          admission:{calls:1,memoryMiB:512,timeoutSeconds:120,initializationSeconds:1}},
        otherServices:{dynamodb:100,s3:100,kms:100,logs:100,network:100,retention:100}},
      financial:{evidenceHash:image,serviceBoundsHash:pin('f'),observedAt:now,expiresAt:deadline+600,
        observedAccountCostMicroUsd:0,parentReservedMicroUsd:snapshot.state.reservedMicroUsd,maximumAdditionalMicroUsd:100000}};
    const phases:string[]=[];
    const limits={remaining:1024,denied:false};
    const scopedDb=host.boundedAdaptiveLaunchClient(db,'db',signal,limits);
    const scopedS3=host.boundedAdaptiveLaunchClient(s3,'s3',signal,limits);
    const upstreamPrefixes=stages.slice(0,4).map(s=>`jobs/v2/${s}/${campaign}/${f.configurationHash.slice(7)}/`);
    const objects=new host.AdaptiveVersionedObjects(scopedS3,account,bucket,
      [...upstreamPrefixes,`adaptive/${child}/configuration/`],host.adaptiveLaunchObjectLimits);
    const registry=new host.AdaptiveRuntimeRegistry(scopedDb,table,objects);
    const watchdog=async()=>{
      const loaded=await registry.load(campaign,signal);
      await host.propagateRegisteredParentStop(loaded,parent,
        new host.AdaptiveSessionStore(db,table,runtime.controller,loaded.binding.grantHash),signal,clock);
      const result=await host.adaptiveWatchdogHostTick(ecs,db,runtime.controller,loaded.watchdog,loaded.manifest.watchdogHash,clock(),signal);
      assert.equal(result.scopeHash,loaded.manifest.watchdogHash);
      watchdogTicks++;
    };
    const pre=await host.preRegistryWatchdogTick(db,ecs,workerRuntime.cluster,clock(),signal);
    assert.equal(pre.adaptiveReady,false);
    const begin=performance.now(), month='MONTH#'+new Date(now*1000).toISOString().slice(0,7);
    const prior=(await get(month,'EXECUTION_RESERVATIONS')).reserved_micro_usd;
    const launched=await host.boundAdaptiveLaunch(encode(envelope),hash(envelope),{
      db:scopedDb,table,registry,processor:runtime.controller,
      parent:{...parentPorts,read:(k:string,v:string)=>objects.read(k,v,signal)},
      verifyEvidence:async(e:unknown)=>assert.deepEqual(e,envelope), // synthetic financial evidence boundary
      transport:{describe:async(a:string)=>({arn:a,definition,type:'STANDARD',status:'ACTIVE'}),
        start:async(request:any)=>{
          assert.equal(++starts,1);assert.equal(request.stateMachineArn,controllerArn);
          assert.equal(request.name,child);startWork=JSON.parse(request.input).work;
          assert.deepEqual(startWork,work);return {executionArn:controller.executionArn};
        }},
      sleep:watchdog,diagnosticPhase:(name:string)=>phases.push(name),
    },clock)({work,executionArn:parentExecution,enteredTime:new Date(clock()*1000).toISOString()},
      {invokedFunctionArn:launchArn,functionVersion:'1',awsRequestId:'11111111-1111-4111-8111-111111111111'},signal);
    const launchMs=Math.round(performance.now()-begin);
    assert.equal(launched.schemaVersion,'14B.adaptive-controller-started.1');assert.equal(starts,1);
    assert.equal(trace.launch.upstreamGet,287);assert.equal(trace.launch.conditionalPut??0,0);assert.equal(trace.launch.head??0,0);
    assert(watchdogTicks>0);
    assert.equal((await get(month,'EXECUTION_RESERVATIONS')).reserved_micro_usd,prior+100000);
    assert((await get(parentPk,'ADAPTIVE_CONTROLLER_START_ACK')).canonical);
    const loaded=await registry.load(campaign,signal),binding=loaded.binding;
    assert.equal(loaded.registryVersion,'14B.adaptive-runtime-binding.2');
    const sessions=new host.AdaptiveSessionStore(db,table,runtime.controller,binding.grantHash,clock);
    phase='workers';
    if(workerHashes){
      const assembly=workerHashes.assemblyHash;
      assert.notEqual(assembly,workerRuntime.workerDllSha256);
      dp=await dpPolicyProxy(adaptiveDpIam(account,child,workerRuntime.codeRevision,assembly.slice(7)));
      for(const [name,scope]of [
        ['entry DLL',`adaptive-dp-14B.1|${child}|p|dp-shared-14A.1|${workerRuntime.codeRevision}|${workerRuntime.workerDllSha256.slice(7)}`],
        ['foreign campaign',`adaptive-dp-14B.1|foreign|p|dp-shared-14A.1|${workerRuntime.codeRevision}|${assembly.slice(7)}`],
      ]){
        const denial:Response=await fetch(dp.endpoint,{method:'POST',headers:{'x-amz-target':'DynamoDB_20120810.GetItem'},
          body:encode({TableName:'adaptive-rho-dev-distinguished-points',Key:{scope:{S:scope},point:{S:'SOLUTION'}}}),signal});
        assert.equal(denial.status,400,name);
        assert.equal((await denial.json() as any).__type,'AccessDeniedException');
      }
    }
    const workerRunner=await loadInstalledWorkerRunner();
    const controllerContext={invokedFunctionArn:loaded.controller.functionArn,functionVersion:'1',
      awsRequestId:'33333333-3333-4333-8333-333333333333'};
    const gatewayContext={invokedFunctionArn:loaded.gateway.identity.functionAliasArn,functionVersion:'1'};
    const boundClients=(role:'controller'|'gateway')=>{
      const budget={remaining:role==='controller'?512:64,denied:false};
      const bound=(client:unknown,service:string)=>host.boundedRegisteredClient(client,role,service,signal,budget);
      return {db:bound(db,'db'),ecs:bound(ecs,'ecs'),s3:bound(s3,'s3')};
    };
    const runTick=host.registeredAdaptiveDispatch('controller',envelope.profile,registry,
      (registration:any,event:unknown,context:unknown,s:AbortSignal)=>{
        const clients=boundClients('controller'),source=Buffer.from(registration.package.prepared.artifacts['source.json']);
        return host.composeAdaptiveController(registration.controller,registration.manifest.controllerHash,source,
          clients.db,clients.ecs,clients.s3,runtime)(event,context,s);
      });
    const runGateway=host.registeredAdaptiveDispatch('gateway',envelope.profile,registry,
      (registration:any,event:unknown,context:unknown,s:AbortSignal)=>{
        const clients=boundClients('gateway');
        return host.composeAdaptiveGateway(registration.gateway,clients.db,clients.ecs,runtime)(event,context,s);
      });
    async function runWorker(task:any){
      const effect=await sessions.inspectEffect(child,'DISPATCH',task.startedBy,signal);
      assert(effect);
      const identity=loaded.gateway.identity,sessionId=task.taskArn.split('/').at(-1);
      const invoke=(operation:string,extra:Record<string,unknown>={},s=signal)=>runGateway({
        version:'2.0',routeKey:'$default',rawPath:'/',rawQueryString:'',isBase64Encoded:false,
        requestContext:{domainName:identity.urlDomain,accountId:account,timeEpoch:Date.now(),
          http:{method:'POST',path:'/'},authorizer:{iam:{accountId:account,
            userArn:'arn:aws:sts::'+account+':assumed-role/adaptive-rho-dev-adaptive-worker/'+sessionId,
            userId:identity.roleId+':'+sessionId}}},
        body:encode({schemaVersion:operation==='ready'?'14B.adaptive-readiness-request.1':'14B.adaptive-gateway-request.1',
          campaign:child,token:task.startedBy,operation,dispatchHash:effect.digest,...extra}),
      },gatewayContext,s);
      const output=await workerRunner({dotnet:'/usr/share/dotnet/dotnet',dll:join(workerDir,'AdaptiveRho.Worker.dll'),
        workspaceRoot:'/tmp/work',pins:workerPins,endpoint:dp?.endpoint??endpoint},{
        ready:async s=>(await invoke('ready',{},s)).ready,
        bootstrap:async s=>JSON.parse((await invoke('bootstrap',{},s)).bootstrap),
        guard:async s=>{await invoke('guard',{},s);},
        publish:async(canonical,s,result)=>{const ack=await invoke('progress',{canonical,...(result?{result}:{})},s);
          assert.equal(ack.acknowledgedHash,adaptiveProgressAcknowledgement(canonical,result));},
      },dispatch=>new AdaptiveWorkerArtifacts(s3 as any,dispatch),signal);
      assert.equal(output.result.sha256,output.expectation.resultHash);
      Object.assign(task,{lastStatus:'STOPPED',desiredStatus:'STOPPED',stoppedAt:new Date(clock()*1000),
        containers:[{name:'worker',imageDigest:workerRuntime.imageDigest,lastStatus:'STOPPED',exitCode:0}]});
    }
    await assert.rejects(runGateway({body:'{}'},gatewayContext,signal));
    const controllerTicks=[];
    let completedLocalWorkers=0;
    for(let sequence=0;sequence<specification.maximumTicks;sequence++){
      const tick=await runTick({schemaVersion:'14B.adaptive-tick-request.1',executionArn:controller.executionArn,sequence},
        controllerContext,signal);
      assert.equal(tick.sequence,sequence);assert.equal(tick.replayed,false);
      controllerTicks.push(tick.status);
      if(tick.status==='completed')break;
      assert.equal(tick.status,'progress');
      for(const task of targets.values())if(task.lastStatus==='RUNNING'){
        await runWorker(task);
        completedLocalWorkers++;
      }
      await watchdog();
      assert.equal((await get('EXECUTION_GLOBAL','CAPACITY')).active,0);
    }
    assert.equal(controllerTicks.at(-1),'completed');
    assert.equal(completedLocalWorkers,2);
    assert.equal(trace.workers.resultList??0,0);
    assert.equal((await sessions.inspect(child,signal)).summary.active,0);
    const funded=(await get(month,'EXECUTION_RESERVATIONS')).reserved_micro_usd;
    const completionProfile:AdaptiveCompletionProfile={schemaVersion:'14B.adaptive-completion-profile.1',account,parents:[campaign],
      producerImageDigest:image,runtimeHash:binding.runtimeHash,runtimeInventoryHash:binding.runtimeInventoryHash,
      validatorSourceHash:binding.validatorSourceHash,executionEnvironment:'aws'};
    const completionContext={invokedFunctionArn:completionArn,functionVersion:completionVersion,awsRequestId:'22222222-2222-4222-8222-222222222222'};
    const launchReference=encode({key:'adaptive-launch/'+campaign+'/'+image.slice(7)+'.json',
      version:'offline-capsule',sha256:image,bytes:1});
    const policies=adaptiveOperationalIam({profile:envelope.profile,configurationHash:f.configurationHash,
      month:month.slice(6),controllerWorkflowArn:controllerArn,launchReference});
    const completionTransaction=policies.completion.Statement.find(s=>s.Sid==='CompleteBoundAdaptivePairTransaction');
    assert(completionTransaction,'missing completion transaction permission');
    assert.deepEqual(completionTransaction.Action,['dynamodb:PutItem']);
    assert.equal(completionTransaction.Condition.StringEquals['dynamodb:EnclosingOperation'],'TransactWriteItems');
    const leadingKeys=completionTransaction.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'];
    const completionDb={config:db.config,send:async(command:any,options:any)=>{
      const items=command.input?.TransactItems;
      if(items){
        count('authorizedTransaction');
        const keys=new Set(items.map((item:any)=>item.Put?.Item.pk??item.ConditionCheck?.Key.pk));
        assert.deepEqual([...keys].sort(),[...leadingKeys].sort());
        for(const item of items){
          assert.equal((item.Put??item.ConditionCheck)?.TableName,table);
          if(item.Put)assert.equal(item.Put.Item.pk,parentPk);
        }
      }
      return db.send(command,options);
    }};
    const clients={db:completionDb,s3,ecs,sfn};
    const completeEvent={operation:'complete',executionArn:controller.executionArn,work:startWork};
    phase='completion';
    const done=await host.composeAdaptiveCompletion(completionProfile,runtime,clients,completeEvent,completionContext,signal);
    assert.equal(done.callbackAcknowledged,true);assert.equal(callbacks,1);
    assert.equal(trace.completion.upstreamGet,287);assert.equal(trace.completion.conditionalPut,4);
    assert.equal(trace.completion.authorizedTransaction,3);
    assert.equal(trace.completion.head??0,0);
    phase='verify';
    const result=await host.composeAdaptiveCompletion(completionProfile,runtime,clients,
      {operation:verificationOperation,executionArn:parentExecution,output:callbackOutput},completionContext,signal);
    assert.equal(result.verified,true);
    assert.equal(result.completionHash,done.completionHash);
    assert.equal((await parent.completed(campaign,'execution')).sha256,callbackOutput.execution.sha256);
    assert.equal((await parent.completed(campaign,'reduction')).sha256,callbackOutput.reduction.sha256);
    await assert.rejects(host.composeAdaptiveCompletion(completionProfile,runtime,clients,completeEvent,completionContext,signal));
    assert.equal(callbacks,1);
    assert.equal((await get(month,'EXECUTION_RESERVATIONS')).reserved_micro_usd,funded);
    const rows=await db.send(new ScanCommand({TableName:table,ConsistentRead:true}));
    assert(!encode(rows.Items).includes(token));
    if(dp)assert(dp.seen.allowed>0&&dp.seen.denied===2,'actual worker DP requests did not match generated policy');
    console.log(encode({status:'PASS_INSTALLED_ADAPTIVE_STAGE5_TO_PAIR',hostSha256:process.argv[2],fixtureSha256:process.argv[3],
      launchMs,phases,completedLocalWorkers,controllerTicks,watchdogTicks,controllerStarts:starts,callbacks,verifiedStages:['execution','reduction'],
      executionHash:callbackOutput.execution.sha256,reductionHash:callbackOutput.reduction.sha256,verifiedCompletionVersion:completionVersion,
      runtimeInventoryHash,projectedInventoryVerified:projectedInventoryHash!==undefined,trace,
      emulated:['AWS S3','AWS ECS','AWS Step Functions','financial evidence','Step Functions scheduling of real registered controller ticks'],
      loopbackOnly:true,dynamoDbLocal:true,actualDotNetWorker:true,actualPythonEquation:true,dpPolicyRequests:dp?.seen,awsCalls:0,awsWrites:0}));
  } finally {dp?.close();raw.destroy();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
