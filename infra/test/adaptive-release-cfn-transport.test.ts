import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {advanceReleaseTransaction,releaseHash,type ReleaseJournal,type ReleaseTransactionPlan} from '../lib/adaptive-release-transaction.js';
import {adaptiveHostReleaseEnvironment,adaptiveReleaseHosts} from '../lib/adaptive-host-release-template.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {adaptiveHostReleasePin} from '../lib/adaptive-host-release.js';
import {adaptiveReleaseChangeSetName,adaptiveReleaseTemplateKey,createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseAwsCall} from '../scripts/support/adaptive-release-cfn-transport.js';
import {composeRuntimeRelease,createAdaptiveRuntimeReleasePorts,type HostReleaseInput} from '../scripts/support/adaptive-runtime-release-ports.js';
import {adaptiveReleaseCliRequest,adaptiveReleaseProductionCallLimit,createAdaptiveReleaseAwsSession,adaptiveReleaseCredentialIsFresh} from '../scripts/support/adaptive-release-aws-session.js';
import {progressAdaptiveRelease} from '../lib/adaptive-release-progress.js';
import {AdaptiveReleaseFileJournal,AdaptiveReleaseEvidenceJournal} from '../scripts/support/adaptive-release-file-journal.js';

const account='000000000000',execStack='AdaptiveRhoPlatform-dev-ExecutionPlane',ctrlStack='AdaptiveRhoPlatform-dev-ControlPlane';
test('production AWS call ceiling is explicit and cannot be exceeded',()=>{
  assert.equal(adaptiveReleaseProductionCallLimit,4000);
  assert.doesNotThrow(()=>createAdaptiveReleaseAwsSession({account,allowMutations:false,maximumCalls:adaptiveReleaseProductionCallLimit}));
  assert.throws(()=>createAdaptiveReleaseAwsSession({account,allowMutations:false,maximumCalls:adaptiveReleaseProductionCallLimit+1}));
});
test('release session call-bound guard prevents an authorized write before AWS transport',async()=>{
 let guards=0;const call=createAdaptiveReleaseAwsSession({account,allowMutations:true,beforeWrite:operation=>{
  guards++;assert.equal(operation,'dynamodb:put-item');throw Error('write window exhausted');}}),campaign='v2-call-bound-fixture',
 input={TableName:'adaptive-rho-dev-control-metadata',Item:{pk:{S:'SCIENTIFIC_UPSTREAM_RUNTIME#'+campaign},sk:{S:'BINDING'},
  version:{S:'14B.scientific-upstream-registry.1'},state:{S:'SEALED'},profile_hash:{S:'sha256:'+'1'.repeat(64)},digest:{S:'sha256:'+'2'.repeat(64)},canonical:{S:'{}'}},
  ConditionExpression:'attribute_not_exists(pk) AND attribute_not_exists(sk)',ReturnConsumedCapacity:'NONE'};
 await assert.rejects(call('dynamodb:put-item',input),/write window exhausted/);assert.equal(guards,1);
});
const root=resolve(__dirname,'../../'),artifact=(folder:string,file:string)=>JSON.parse(readFileSync(resolve(root,'artifacts/step14b',folder,file+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const baseline='adaptive-baseline-20800217-3c7c-4ad1-aeb0-116186b95d64',release='adaptive-retained-host-release-20260917';
const toInventory=(rows:any[])=>Object.fromEntries(rows.map(r=>[r.LogicalResourceId,{type:r.ResourceType,physicalId:r.PhysicalResourceId}])) as ReleaseInventory;
function fixture(kind:'worker-image'|'disabled-hosts'='worker-image',approvedTiming=false){
  const b=artifact(release,'template.redacted'),proof=artifact(release,'verified'),oldProfile=adaptiveRegistryDeployment(proof.readback.profile);
  const oldWorkerImage=oldProfile.runtime.imageDigest,newWorkerImage=releaseHash('local-new-worker'),newHostImage=releaseHash('local-new-host');
  for(const role of adaptiveReleaseHosts)b.Resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties.Environment={
    Variables:adaptiveHostReleaseEnvironment(role,oldProfile,adaptiveHostReleasePin.platform)};
  const beforeTask={taskDefinition:{taskDefinitionArn:oldProfile.runtime.taskDefinition,revision:1,status:'ACTIVE',family:'adaptive-rho-dev-adaptive-execution',
    cpu:'1024',memory:'2048',taskRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,
    executionRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,containerDefinitions:[{name:'worker',command:['--adaptive-worker'],
      stopTimeout:30,image:`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${oldWorkerImage}`}]},tags:[{key:'Project',value:'AdaptiveRhoPlatform'}]};
  const nextTask=structuredClone(beforeTask);nextTask.taskDefinition.taskDefinitionArn=oldProfile.runtime.taskDefinition.replace(/:\d+$/,':47');
  nextTask.taskDefinition.revision=47;nextTask.taskDefinition.containerDefinitions[0].image=nextTask.taskDefinition.containerDefinitions[0].image.replace(oldWorkerImage,newWorkerImage);
  const ri=toInventory(artifact(baseline,'ExecutionPlane-resources')),oi=toInventory(artifact(baseline,'ControlPlane-resources'));
  const nextProfile=structuredClone(oldProfile);nextProfile.runtime.taskDefinition=nextTask.taskDefinition.taskDefinitionArn;
  nextProfile.runtime.imageDigest=newWorkerImage;nextProfile.runtimeInventoryHash=releaseHash('actual-runtime-inventory');
  const input:HostReleaseInput={account,before:b,other:artifact(baseline,'ControlPlane-template'),beforeInventory:ri,otherInventory:oi,beforeTask,oldWorkerImage,newWorkerImage,
    oldProfile,newProfile:nextProfile,oldHostImage:adaptiveHostReleasePin.platform,newHostImage,
    observedWorker:{taskDefinition:nextProfile.runtime.taskDefinition,imageDigest:newWorkerImage,oldRevisionActive:true,launchAuthorized:false}};
  if(approvedTiming){assert.equal(kind,'disabled-hosts');nextProfile.runtime.taskSeconds=120;
    const cfg=(name:string)=>readFileSync(resolve(root,'configs',name));input.timingDecision={decision:cfg('adaptive-technical-envelope-6x120-20260917.json'),
      prior:cfg('adaptive-technical-envelope.json'),operating:cfg('adaptive-operating-budget-review-20260917.json')};}
  if(kind==='disabled-hosts'){input.before=composeRuntimeRelease('worker-image',input).phase.template;
    input.beforeInventory.AdaptiveWorkerTask.physicalId=nextTask.taskDefinition.taskDefinitionArn;}
  const composition=composeRuntimeRelease(kind,input),phase=composition.phase;
  const values=new Map<string,unknown>(),calls:{op:string;input:any}[]=[],saved:any[]=[];
  const journal:ReleaseJournal={get:k=>values.get(k),putExclusive:(k,v)=>{assert(!values.has(k));values.set(k,structuredClone(v));}};
  const dependency={localFixture:'previous worker phase receipt; not cloud evidence'};
  if(kind==='disabled-hosts')values.set('worker-image/complete',dependency);
  const plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:kind,stack:execStack,
    approvalId:'LOCAL-TRANSPORT-TEST-NOT-CLOUD-AUTHORITY',inputHash:composition.inputHash,templateHash:phase.templateHash,baselineHash:phase.baselineHash,
    otherStackHash:releaseHash(input.other),reviewedEffectsHash:composition.reviewedEffectsHash,issuedAt:900,expiresAt:2000,
    dependencyReceipts:kind==='disabled-hosts'?{'worker-image':releaseHash(dependency)}:{}};
  const name=adaptiveReleaseChangeSetName(plan),stackId=`arn:aws:cloudformation:us-east-1:${account}:stack/${execStack}/synthetic`,
    changeId=`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`;
  const state={published:false,created:false,executed:false,creating:false,pending:false,paginated:false,rightsAt:1000,fault:'',lostAck:'',clock:1000};
  const afterInventory=structuredClone(ri);
  afterInventory.AdaptiveWorkerTask.physicalId=nextTask.taskDefinition.taskDefinitionArn;
  if(kind==='disabled-hosts')for(const [role,id] of Object.entries((phase as any).versionIds))afterInventory[id as string]={type:'AWS::Lambda::Version',
    physicalId:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${role}:17`};
  const hostSnapshots=artifact(release,'configured-snapshots');
  const changes=()=>({ChangeSetId:changeId,ChangeSetName:name,StackId:stackId,StackName:execStack,Description:'Adaptive release '+releaseHash(plan),
    CreationTime:new Date(1000*1000).toISOString(),Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',
    ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',
    Changes:[...phase.modified.map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:phase.template.Resources[id].Type,
      Action:'Modify',Replacement:id==='AdaptiveWorkerTask'?'True':'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',
        Name:id==='AdaptiveWorkerTask'?'ContainerDefinitions':'Code',RequiresRecreation:id==='AdaptiveWorkerTask'?'Always':'Never'}}]}})),
      ...phase.added.map(id=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::Lambda::Version',Action:'Add'}}))]});
  const rows=(inv:ReleaseInventory)=>({StackResourceSummaries:Object.entries(inv).map(([id,r])=>({LogicalResourceId:id,ResourceType:r.type,PhysicalResourceId:r.physicalId,ResourceStatus:'CREATE_COMPLETE'}))});
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: missing '+op);
    const write=['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op);
    if(write){const key=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';
      assert(values.has(kind+'/'+key+'-intent'),'durable intent must precede the real API request');}
    let r:any;
    switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:state.fault==='root'?`arn:aws:iam::${account}:root`:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,
        RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,
        StackStatus:state.executed&&q.StackName===execStack?(state.fault==='rollback'?'UPDATE_ROLLBACK_COMPLETE':state.pending?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'):'UPDATE_COMPLETE',
        Parameters:[{ParameterKey:'BootstrapVersion',ParameterValue:'preserve'}]}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.StackName===ctrlStack?(state.fault==='other-drift'?{}:input.other):
        q.ChangeSetName||state.executed?phase.template:input.before)};break;
      case 'cloudformation:list-stack-resources':r=rows(q.StackName===ctrlStack?oi:state.executed?afterInventory:ri);
        if(state.paginated&&r.StackResourceSummaries.length>100){const all=r.StackResourceSummaries;
          r=q.NextToken?{StackResourceSummaries:all.slice(100)}:{StackResourceSummaries:all.slice(0,100),NextToken:'page-two'};}
        if(state.fault==='pages')r.NextToken='not-complete';break;
      case 'ecs:list-tasks':r={taskArns:state.fault==='active-task'?['synthetic-task']:[]};break;
      case 'stepfunctions:list-executions':r={executions:state.fault==='active-workflow'?[{name:'busy'}]:[]};break;
      case 'stepfunctions:describe-state-machine':{
        const found=Object.entries(ri).find(([,v])=>v.physicalId===q.stateMachineArn);assert(found);const id=found[0];
        r={stateMachineArn:q.stateMachineArn,status:'ACTIVE',type:'STANDARD',definition:JSON.stringify(input.before.Resources[id].Properties.Definition)};break;
      }
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;
      case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert.equal(q.ExpectedBucketOwner,account);assert(!state.published);state.published=true;r={VersionId:'fixture-version+/='};break;
      case 's3:get-object':assert(state.published,'NoSuchKey');r={VersionId:state.fault==='unversioned'?'null':'fixture-version+/=',
        ChecksumSHA256:Buffer.from(plan.templateHash.slice(7),'hex').toString('base64'),Body:Buffer.from(JSON.stringify(phase.template)),
        ContentLength:Buffer.byteLength(JSON.stringify(phase.template)),ServerSideEncryption:'aws:kms'};
        if(state.fault==='wrong-bytes')r.Body=Buffer.from('{}');break;
      case 'cloudformation:create-change-set':assert(!state.created);state.created=true;
        assert(String(q.TemplateURL).endsWith('?versionId=fixture-version%2B%2F%3D'));assert.deepEqual(q.Parameters,[{ParameterKey:'BootstrapVersion',UsePreviousValue:true}]);
        r={Id:changeId,StackId:stackId};break;
      case 'cloudformation:describe-change-set':assert(state.created);if(state.fault==='change-gone-after-execute'&&state.executed)throw Error('ChangeSetNotFound');r=changes();
        if(state.fault==='extra-detailed-change'&&q.IncludePropertyValues)r.Changes.push(r.Changes[0]);break;
      case 'cloudformation:execute-change-set':assert(!state.executed);assert.equal(q.ChangeSetName,changeId);state.executed=true;r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:state.fault==='event-denied'?[{ClientRequestToken:'step14b-execute-change-set-'+releaseHash(plan).slice(7,39),
        ResourceStatusReason:'AccessDenied: missing iam:PutRolePolicy'}]:state.executed?[{ClientRequestToken:'step14b-execute-change-set-'+releaseHash(plan).slice(7,39),
        LogicalResourceId:execStack,ResourceType:'AWS::CloudFormation::Stack',ResourceStatus:state.pending?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE'}]:[]};break;
      case 'ecs:describe-task-definition':r=structuredClone(q.taskDefinition===beforeTask.taskDefinition.taskDefinitionArn?beforeTask:nextTask);
        if(state.fault==='old-task-inactive'&&state.executed&&q.taskDefinition===beforeTask.taskDefinition.taskDefinitionArn)r.taskDefinition.status='INACTIVE';break;
      case 'lambda:get-alias':r={AliasArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`,
        FunctionVersion:state.fault==='alias-drift'&&state.executed?'99':ri.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1)};break;
      case 'lambda:get-function-concurrency':r={ReservedConcurrentExecutions:state.fault==='active-before'||(state.fault==='activated'&&state.executed)?1:0};break;
      case 'lambda:get-function':{
        const name=String(q.FunctionName),role=adaptiveReleaseHosts.find(x=>name.includes('adaptive-'+x));assert(role);
        r=structuredClone(hostSnapshots[role].function);r.Configuration.FunctionArn=name;
        const isNew=name.endsWith(':17'),latest=!name.startsWith('arn:');
        if(kind==='disabled-hosts'&&(isNew||latest)){
          r.Configuration.Version=isNew?'17':'$LATEST';r.Configuration.FunctionArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${role}${isNew?':17':''}`;
          r.Configuration.Environment={Variables:adaptiveHostReleaseEnvironment(role,nextProfile,newHostImage)};
          r.Code.ResolvedImageUri=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${newHostImage}`;
          r.Configuration.Description=isNew?'Paired budget-policy runtime; disabled pending reviewed cutover':'';
          if(state.fault==='host-env')r.Configuration.Environment.Variables.EXTRA='unapproved';
          if(state.fault==='latest-drift'&&latest)r.Configuration.MemorySize=1024;
        }else r.Configuration.Version=name.split(':').at(-1);
        r.Code.Location='https://example.invalid/?X-Amz-Signature=DO-NOT-PERSIST';break;
      }
      default:throw Error('unimplemented local fixture operation '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost response after accepted write');}return r;
  };
  const ports=()=>createAdaptiveRuntimeReleasePorts(plan,input,{call,now:()=>state.clock,
    permissions:async c=>({at:state.rightsAt,inputHash:c.plan.inputHash,policyReadbackHash:releaseHash('LOCAL permission fixture; NOT a cloud PASS')}),
    save:(label,e)=>saved.push({label,e})});
  const run=(mode:'prepare'|'execute'|'reconcile'='execute')=>advanceReleaseTransaction(plan,journal,ports(),mode,mode==='reconcile'?undefined:releaseHash(plan));
  return {input,composition,plan,journal,state,calls,saved,ports,run,values};
}
for(const phase of ['worker-image','disabled-hosts'] as const)test(phase+': full local API-shape transaction to actual-revision readback',async()=>{
  const f=fixture(phase),result=await f.run();assert.equal(result.status,'complete');
  assert.deepEqual(f.calls.filter(x=>['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(x.op)).map(x=>x.op),
    ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set']);
  assert(f.calls.some(x=>x.op==='ecs:describe-task-definition'&&String(x.input.taskDefinition).endsWith(':47')));
  assert(f.calls.some(x=>x.op==='cloudformation:describe-change-set'&&x.input.IncludePropertyValues===true));
  assert(!JSON.stringify(f.saved).includes(account));assert(!JSON.stringify(f.saved).includes('DO-NOT-PERSIST'));
  const count=f.calls.length;assert.equal((await f.run()).status,'already-complete');assert.equal(f.calls.length,count);
});
for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])test('cold resume reconciles lost '+op+' ACK without resending',async()=>{
  const f=fixture();f.state.lostAck=op;await assert.rejects(f.run(),/lost response/);assert.equal(f.calls.at(-1)?.op,op);
  const writesBefore=f.calls.filter(x=>x.op===op).length;await f.run('reconcile');
  await f.run();assert.equal(f.calls.filter(x=>x.op===op).length,writesBefore);assert(f.values.has('worker-image/complete'));
});
test('pending change set and pending update resume without repeated writes',async()=>{
  const f=fixture();f.state.creating=true;assert.equal((await f.run()).status,'pending-change-set');
  f.state.creating=false;f.state.pending=true;assert.equal((await f.run()).status,'pending-readback');
  f.state.pending=false;f.state.clock=3000;assert.equal((await f.run('reconcile')).status,'complete');
  for(const op of ['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'])assert.equal(f.calls.filter(x=>x.op===op).length,1);
});
test('completed stack readback does not depend on an executed change set still existing',async()=>{
  const f=fixture();f.state.fault='change-gone-after-execute';const result=await f.run();assert.equal(result.status,'complete');
  assert(f.calls.some(x=>x.op==='cloudformation:describe-stack-events'));
});
test('disabled-host timing bytes survive a real durable JSON cold round-trip without changing plan hashes',()=>{
  const f=fixture('disabled-hosts',true),before=composeRuntimeRelease('disabled-hosts',f.input),frozen=JSON.parse(JSON.stringify(before.input));
  const resumed=composeRuntimeRelease('disabled-hosts',frozen);assert.equal(resumed.inputHash,before.inputHash);assert.equal(resumed.reviewedEffectsHash,before.reviewedEffectsHash);
  assert.equal(resumed.phase.templateHash,before.phase.templateHash);assert.deepEqual(resumed.phase.template,before.phase.template);
  for(const mutation of [
    (x:any)=>{delete x.timingDecision.decision['0'];},
    (x:any)=>{x.timingDecision.prior['0']=256;},
    (x:any)=>{x.timingDecision.operating.extra=1;},
  ]){const bad=JSON.parse(JSON.stringify(frozen));mutation(bad);assert.throws(()=>composeRuntimeRelease('disabled-hosts',bad));}
});
for(const fault of ['root','active-task','active-workflow','active-before','pages','other-drift','stepfunctions:describe-state-machine'])test('preflight rejects '+fault+' before any AWS mutation',async()=>{
  const f=fixture();f.state.fault=fault;await assert.rejects(f.run());assert(!f.calls.some(x=>x.op==='s3:put-object'));assert(!f.values.has('worker-image/complete'));
});
for(const fault of ['wrong-bytes','unversioned','extra-detailed-change'])test('publication/review rejects '+fault+' without execution',async()=>{
  const f=fixture();f.state.fault=fault;await assert.rejects(f.run());assert(!f.state.executed);
});
for(const fault of ['old-task-inactive','alias-drift','activated','event-denied','rollback'])test('postdeploy rejects '+fault+' instead of completion receipt',async()=>{
  const f=fixture();f.state.fault=fault;await assert.rejects(f.run());assert(!f.values.has('worker-image/complete'));
  if(fault==='event-denied')assert.equal(f.calls.at(-1)?.op,'cloudformation:describe-stack-events');
});
for(const fault of ['host-env','latest-drift'])test('qualified disabled-host readback rejects '+fault,async()=>{
  const f=fixture('disabled-hosts');f.state.fault=fault;await assert.rejects(f.run());assert(!f.values.has('disabled-hosts/complete'));
});
for(const op of ['sts:get-caller-identity','s3:put-object','cloudformation:create-change-set','cloudformation:describe-change-set','cloudformation:execute-change-set','ecs:describe-task-definition'])
  test('AccessDenied '+op+' stops immediately and latches this transport',async()=>{
    const f=fixture(),ports=f.ports();f.state.fault=op;
    await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,ports,'execute',releaseHash(f.plan)),/AccessDenied/);
    assert.equal(f.calls.at(-1)?.op,op);const n=f.calls.length;
    await assert.rejects(ports.inspect(f.plan),/stopped/);assert.equal(f.calls.length,n);
  });
test('fresh permission evidence is required and late cutover cannot enter inert runtime adapter',async()=>{
  const f=fixture();f.state.rightsAt=1;await assert.rejects(f.run(),/stale/);assert(!f.state.published);
  f.plan.phase='execution-cutover';assert.throws(()=>f.ports(),/cutover/);
});
test('CLI requests disable retries/paging/endpoints and cannot inherit root environment credentials',()=>{
  const r=adaptiveReleaseCliRequest('sts:get-caller-identity',{},
    {PATH:'local-path',AWS_ACCESS_KEY_ID:'old',AWS_SECRET_ACCESS_KEY:'old-secret',AWS_SESSION_TOKEN:'old-token',AWS_ENDPOINT_URL:'https://untrusted.invalid',AWS_PROFILE:'root'},true);
  assert.equal(r.command,'aws');assert(!r.env.AWS_ACCESS_KEY_ID);assert(!r.env.AWS_PROFILE);assert(!r.env.AWS_ENDPOINT_URL);
  assert.equal(r.env.AWS_MAX_ATTEMPTS,'1');assert.equal(r.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');assert(r.args.includes('--no-paginate'));
  assert.throws(()=>adaptiveReleaseCliRequest('ecs:run-task',{}, {},true));
});
test('AWS session refuses forbidden/unauthorized calls before credentials or network access',async()=>{
  for(const op of ['ecs:run-task','lambda:invoke','iam:put-role-policy','cloudformation:delete-stack','s3:put-object']){
    const call=createAdaptiveReleaseAwsSession({account,allowMutations:false});await assert.rejects(call(op,{}),/allowlist|not authorized/);
  }
});

test('short-lived release credentials refresh before a later call without retrying an AWS operation',()=>{
  const now=1_000_000;
  assert.equal(adaptiveReleaseCredentialIsFresh(new Date(now+60_001).toISOString(),now),true);
  assert.equal(adaptiveReleaseCredentialIsFresh(new Date(now+60_000).toISOString(),now),false);
  assert.equal(adaptiveReleaseCredentialIsFresh(new Date(now-1).toISOString(),now),false);
  assert.equal(adaptiveReleaseCredentialIsFresh('invalid',now),false);
  assert.equal(adaptiveReleaseCredentialIsFresh(undefined,now),false);
});

test('one bounded invocation automatically waits through change-set creation and update, without another approval',async()=>{
  const f=fixture(),statuses:string[]=[],waits:number[]=[];f.state.creating=true;
  const r=await progressAdaptiveRelease(f.plan,f.journal,f.ports(),{mode:'execute',authorizedPlanHash:releaseHash(f.plan),maximumPolls:4,intervalMilliseconds:1000,
    progress:async s=>{statuses.push(s.status);},wait:async ms=>{waits.push(ms);f.state.clock++;
      if(f.state.creating){f.state.creating=false;f.state.pending=true;}else f.state.pending=false;}});
  assert.equal(r.status,'complete');assert.equal(r.awsWrites,3);assert.equal(r.polls,2);
  assert.deepEqual(statuses,['pending-change-set','pending-readback','complete']);assert.deepEqual(waits,[1000,1000]);
});
test('automatic waiting neither retries errors nor bypasses a bounded pending/expired approval',async()=>{
  const f=fixture();f.state.creating=true;let waits=0;
  const opts={mode:'execute' as const,authorizedPlanHash:releaseHash(f.plan),maximumPolls:1,intervalMilliseconds:1000,
    progress:async()=>{},wait:async()=>{waits++;}};
  const r=await progressAdaptiveRelease(f.plan,f.journal,f.ports(),opts);
  assert.equal(r.status,'pending-change-set');assert.equal(waits,1);assert(!f.state.executed);
  f.state.creating=false;f.state.clock=3000;await assert.rejects(progressAdaptiveRelease(f.plan,f.journal,f.ports(),opts),/expired|stale/);
  assert(!f.state.executed);assert.equal(waits,1);
  const g=fixture();g.state.fault='s3:put-object';await assert.rejects(progressAdaptiveRelease(g.plan,g.journal,g.ports(),{
  ...opts,authorizedPlanHash:releaseHash(g.plan)}),/AccessDenied/);assert.equal(waits,1);
});

test('runtime transport carries the approved 6x120 decision through actual host configuration readback',async()=>{
  const f=fixture('disabled-hosts',true);assert.equal((await f.run()).status,'complete');
  assert.equal(f.input.newProfile.runtime.taskSeconds,120);
  const proof=f.saved.find(x=>x.label==='disabled-hosts-readback').e.readback.qualified.hosts;
  assert.equal(proof.profile.runtime.taskSeconds,120);assert.equal(proof.allConcurrencyZero,true);assert.equal(proof.launchAuthorized,false);
});
test('complete multi-page resource inventory is collected before review and again after deployment',async()=>{
  const f=fixture('disabled-hosts',true);f.state.paginated=true;assert.equal((await f.run()).status,'complete');
  const pages=f.calls.filter(x=>x.op==='cloudformation:list-stack-resources'&&x.input.NextToken==='page-two');assert(pages.length>=4);
});
test('real durable metadata survives new journal instances without leaking account IDs or replaying cloud writes',async()=>{
  const f=fixture(),path=mkdtempSync(resolve(tmpdir(),'adaptive-release-transport-')),meta=resolve(path,'metadata'),evidence=new AdaptiveReleaseEvidenceJournal(resolve(path,'evidence'));
  // Mirror durable entries into the fake service's intent observer.
  const disk=new AdaptiveReleaseFileJournal(meta),j:ReleaseJournal={get:k=>disk.get(k),putExclusive:(k,v)=>{disk.putExclusive(k,v);f.values.set(k,v);}};
  await advanceReleaseTransaction(f.plan,j,f.ports(),'execute',releaseHash(f.plan));
  for(const row of f.saved)evidence.save(row.label,row.e);
  const n=f.calls.length;const resumed=await advanceReleaseTransaction(f.plan,new AdaptiveReleaseFileJournal(meta),f.ports(),'reconcile');
  assert.equal(resumed.status,'already-complete');assert.equal(f.calls.length,n);
  const files=readdirSync(resolve(path,'evidence'));for(const file of files){const raw=readFileSync(resolve(path,'evidence',file),'utf8');
    assert(!raw.includes(account));assert(!raw.includes('DO-NOT-PERSIST'));}
  const count=files.length;for(const row of f.saved)evidence.save(row.label,row.e);assert.equal(readdirSync(resolve(path,'evidence')).length,count);
  assert.throws(()=>evidence.save('unsafe',{account}));assert.throws(()=>evidence.save('unsafe',{Location:'https://x/?X-Amz-Signature=secret'}));
});

test('pilot finalizer recovery reuses the pinned key with a distinct change set and rejects publication',async()=>{
 const before={Resources:{}},other={Resources:{}},after={Resources:{FinalizerVersion:{Type:'AWS::Lambda::Version'}}};
 const input={review:'piloted rollback'},effects={added:['FinalizerVersion'],modified:[],removed:[]};
 const prior:ReleaseTransactionPlan<'pilot-finalizer'>={
   schemaVersion:'14B.adaptive-release-transaction.1',phase:'pilot-finalizer',approvalId:'LOCAL-TEST',
   stack:execStack,inputHash:releaseHash(input),templateHash:releaseHash(after),baselineHash:releaseHash(before),
   otherStackHash:releaseHash(other),reviewedEffectsHash:releaseHash(effects),issuedAt:100,expiresAt:200,
   dependencyReceipts:{'pilot-validator':releaseHash('validator')}
 };
 const recovery:ReleaseTransactionPlan<'pilot-finalizer-asset-recovery'>={...prior,phase:'pilot-finalizer-asset-recovery'};
 const intent={operation:'publish-template' as const,planHash:releaseHash(recovery),previousHash:recovery.templateHash};
 assert.equal(adaptiveReleaseTemplateKey(recovery),adaptiveReleaseTemplateKey(prior));
 assert.notEqual(adaptiveReleaseChangeSetName(recovery),adaptiveReleaseChangeSetName(prior));
 const key=adaptiveReleaseTemplateKey(prior),version='pinned-template';
 const reads:Array<unknown>=[];
 const ports=createAdaptiveCfnReleasePorts({
   account,plan:recovery,before,other,after,beforeInventory:{},otherInventory:{},input,effects
 },{
   now:()=>120,async call(op,query){
     assert.equal(op,'s3:get-object');assert.equal(query.Key,key);reads.push(query.VersionId);
     return {VersionId:version,Body:Buffer.from(JSON.stringify(after)),ContentLength:Buffer.byteLength(JSON.stringify(after)),
       ServerSideEncryption:'aws:kms',ChecksumSHA256:Buffer.from(recovery.templateHash.slice(7),'hex').toString('base64')};
   },
   permissions:async()=>{assert.fail('unexpected preflight');},review:()=>{assert.fail('unexpected change set review');},
   readback:async()=>{assert.fail('unexpected stack readback');},save:()=>{}
 });
 await assert.rejects(ports.publishTemplate(recovery,intent),/requires the pinned existing template/);
 assert.deepEqual(reads,[]);
 const proof=await ports.reconcileTemplate(recovery,intent);
 assert.equal(proof?.identityHash,releaseHash({bucket:'cdk-hnb659fds-assets-'+account+'-us-east-1',key,version}));
 assert.equal(proof?.intentHash,releaseHash(intent));
 assert.deepEqual(reads,[undefined,version]);
});
