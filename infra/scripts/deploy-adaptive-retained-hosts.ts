/** ADAPTIVE-HOST-RETAINED-DEPLOY only. Durable once-only mutation intents;
 * no direct IAM/ECR writes, activation, invocations, funding or workloads. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {S3Client,PutObjectCommand,GetObjectCommand,GetBucketVersioningCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';import {retainAdaptiveGatewayUrl} from '../lib/adaptive-host-retention.js';
import {reviewAdaptiveRetainedViews} from '../lib/adaptive-host-retained-review.js';
import {adaptiveHostReleasePin as pin,inspectAdaptiveHostReleaseManifest} from '../lib/adaptive-host-release.js';
import {inspectAdaptiveConfiguredHosts,adaptiveReleaseHosts} from '../lib/adaptive-host-release-template.js';
import {inspectAdaptiveFoundationReadback} from '../lib/adaptive-foundation-template.js';import {foundationImagePins} from '../lib/adaptive-foundation-release.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),dir=join(artifacts,'adaptive-retained-host-release-20260917'),
 oldRelease='adaptive-host-release-20260917',oldReview='adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0',
 stack='AdaptiveRhoPlatform-dev-ExecutionPlane',control='AdaptiveRhoPlatform-dev-ControlPlane',mode=process.argv[2],simulation=process.argv[3];
let account='',operation='local',calls=0;
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),
 load=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account)),a=(p:string)=>load('artifacts/step14b/'+p),
 saved=(p:string)=>a('adaptive-retained-host-release-20260917/'+p+'.json');
function save(n:string,v:unknown){const f=openSync(join(dir,n+'.json'),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources',
 'cloudformation:describe-change-set','cloudformation:create-change-set','cloudformation:execute-change-set','cloudformation:describe-stack-events',
 'ecs:list-tasks','ecs:describe-task-definition','stepfunctions:list-executions','stepfunctions:describe-state-machine',
 'ecr:describe-images','ecr:batch-get-image','ecr:get-repository-policy','iam:get-policy','iam:get-policy-version','iam:get-role',
 'iam:list-role-policies','iam:get-role-policy','iam:list-attached-role-policies','lambda:get-function','lambda:get-function-concurrency',
 'lambda:get-alias','lambda:get-function-url-config','events:describe-rule','events:list-targets-by-rule','logs:describe-log-groups']);
function cli(args:string[],env?:NodeJS.ProcessEnv){operation=args.slice(0,2).join(':');assert(allowed.has(operation));assert(++calls<=170);
 if(operation==='cloudformation:create-change-set')assert.equal(mode,'prepare');if(operation==='cloudformation:execute-change-set')assert.equal(mode,'execute');
 const raw=execFileSync('aws',[...args,...(env?[]:['--profile','adaptive-rho-deploy']),'--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...(env??process.env),AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};}
function assume(kind:string){assert(['deploy-role','file-publishing-role'].includes(kind));return cli(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name','adaptive-retained-'+mode,'--duration-seconds','900']).Credentials;}
const envFor=(c:any)=>({...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken});
function template(name:string,env:NodeJS.ProcessEnv,change?:string){const body=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof body==='string'?JSON.parse(body):body;}
function currentPolicy(arn:string){const meta=cli(['iam','get-policy','--policy-arn',arn]);const v=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.Policy.DefaultVersionId]).PolicyVersion;assert(v.IsDefaultVersion);return v;}
function rights(){
 assert.match(simulation,/^adaptive-retained-rights-[a-f0-9-]{36}$/);const sim=a(simulation+'/complete.json');assert(sim.allAllowed&&sim.matchedUserRepairs);assert(Date.now()-Date.parse(sim.at)<1800000,'refresh permission preflight');
 const base='artifacts/step14b/'+sim.source+'/',inspection=load('docs/aws/step14b-adaptive-host-release-inspection-policy.json');inspection.Statement.push(load('docs/aws/step14b-adaptive-host-release-postdeploy-read.proposed.json'));
 const cfn=currentPolicy(`arn:aws:iam::${account}:policy/AdaptiveRhoAdaptiveFoundationCfnDeployment`),reader=currentPolicy(`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformAdaptiveBaselineReadOnly`);
 assert.deepEqual(cfn.Document,load('docs/aws/step14b-adaptive-host-release-cfn-policy.proposed.json'));assert.deepEqual(reader.Document,inspection);
 assert.deepEqual(cfn,load(base+'cloudformation-managed-AdaptiveRhoAdaptiveFoundationCfnDeployment.json').PolicyVersion);
 assert.deepEqual(reader,load(base+'deployment-managed-AdaptiveRhoPlatformAdaptiveBaselineReadOnly.json').PolicyVersion);
 for(const[label,role]of [['cloudformation',`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`],['deployment','AdaptiveRhoPlatformDeploymentRole']]){
  assert.deepEqual(cli(['iam','list-attached-role-policies','--role-name',role]),load(base+label+'-attachments.json'));
 }
 const repo=JSON.parse(cli(['ecr','get-repository-policy','--repository-name','adaptive-rho-dev-workers']).policyText);
 assert.deepEqual(repo,load('docs/aws/step14b-adaptive-host-release-ecr-policy.proposed.json'));
 // Immutable manifests were byte-verified during publication. Verify that both
 // immutable tags and raw host manifests still identify those published bytes.
 for(const p of [pin,foundationImagePins.worker]){
  const d=cli(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageTag='+p.tag]).imageDetails;assert.equal(d.length,1);assert.equal(d[0].imageDigest,p.index);
 }
 const manifest=(digest:string)=>{const r=cli(['ecr','batch-get-image','--repository-name','adaptive-rho-dev-workers','--image-ids','imageDigest='+digest]);assert.equal(r.failures.length,0);assert.equal(r.images.length,1);return r.images[0].imageManifest;};
 inspectAdaptiveHostReleaseManifest(manifest(pin.index),manifest(pin.platform));
 save('rights-'+mode+'-'+randomUUID(),{at:new Date().toISOString(),simulation,cfnVersion:cfn.VersionId,inspectionVersion:reader.VersionId,matched:true});
}
function idle(env:NodeJS.ProcessEnv){
 const inventories:Record<string,any[]>={};
 for(const s of [stack,control]){const r=cli(['cloudformation','list-stack-resources','--stack-name',s],env);assert(!r.NextToken);inventories[s]=r.StackResourceSummaries;}
 for(const status of ['RUNNING','PENDING']){const r=cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);assert(!r.nextToken);assert.equal(r.taskArns.length,0,'active ECS task');}
 const flows=Object.values(inventories).flat().filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachine');assert.equal(flows.length,7);
 for(const f of flows){const r=cli(['stepfunctions','list-executions','--state-machine-arn',f.PhysicalResourceId,'--status-filter','RUNNING']);assert(!r.nextToken);assert.equal(r.executions.length,0,'active workflow');}
 return inventories;
}
function dependencies(inventory:Record<string,any[]>,before:any){
 for(const id of ['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion']){
  const arn=inventory[stack].find(r=>r.LogicalResourceId===id).PhysicalResourceId,v=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]),p=before.Resources[id].Properties;
  assert.deepEqual(JSON.parse(v.definition),p.Definition);assert.equal(v.type,'STANDARD');assert.equal(v.status,'ACTIVE');
  const roleId=p.RoleArn['Fn::GetAtt'][0];assert.equal(v.roleArn,inventory[stack].find(r=>r.LogicalResourceId===roleId).PhysicalResourceId.startsWith('arn:')?inventory[stack].find(r=>r.LogicalResourceId===roleId).PhysicalResourceId:`arn:aws:iam::${account}:role/${before.Resources[roleId].Properties.RoleName}`);
  assert.deepEqual(v.loggingConfiguration,{level:'OFF',includeExecutionData:false});assert.deepEqual(v.tracingConfiguration,{enabled:false});save(id+'-'+mode+'-'+randomUUID(),v);
 }
 const oldBase=a(oldRelease+'/scope.json'),gate=a(oldBase.gateFolder+'/complete.json');
 for(const[n,op]of [['watchdog-rule','describe-rule'],['watchdog-targets','list-targets-by-rule']]){
  const v=cli(['events',op,op==='describe-rule'?'--name':'--rule','adaptive-rho-dev-execution-watchdog-tick']);assert.deepEqual(v,a(gate.baseline+'/'+n+'.json'));}
 const old=a(gate.baseline+'/ScientificV2Workflow80641A01-live.json'),parent=cli(['stepfunctions','describe-state-machine','--state-machine-arn',old.stateMachineArn]);
 assert.deepEqual(JSON.parse(parent.definition),JSON.parse(old.definition));assert.equal(parent.roleArn,old.roleArn);
}
function gatewaySnapshot(inventory:Record<string,any[]>){
 const fn='adaptive-rho-dev-adaptive-gateway',alias=cli(['lambda','get-alias','--function-name',fn,'--name','worker-ingress']);
 const get=(q?:string)=>cli(['lambda','get-function','--function-name',fn,...(q?['--qualifier',q]:[]),'--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']);
 return {gateway:get(),version:get(alias.FunctionVersion),alias,concurrency:cli(['lambda','get-function-concurrency','--function-name',fn]),
  url:cli(['lambda','get-function-url-config','--function-name',fn,'--qualifier','worker-ingress']),workerRole:cli(['iam','get-role','--role-name','adaptive-rho-dev-adaptive-worker']).Role,
  workerInlinePolicies:cli(['iam','list-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).PolicyNames,
  workerAttachedPolicies:cli(['iam','list-attached-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).AttachedPolicies,
  task:cli(['ecs','describe-task-definition','--task-definition',inventory[stack].find(r=>r.LogicalResourceId==='AdaptiveWorkerTask').PhysicalResourceId]).taskDefinition};
}
function preflight(env:NodeJS.ProcessEnv){
 rights();const s=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
 assert.equal(cli(['cloudformation','describe-stacks','--stack-name',control],env).Stacks[0].StackStatus,'UPDATE_COMPLETE');
 const before=template(stack,env),oldScope=a(oldRelease+'/scope.json');assert.equal(hash(before),oldScope.baselineHash);assert.deepEqual(template(control,env),a(oldReview+'/ControlPlane-template.json'));
 const inventory=idle(env);assert.equal(inventory[stack].length,117);assert.equal(inventory[control].length,97);
 for(const[name,label]of [[stack,'ExecutionPlane'],[control,'ControlPlane']])for(const r of a(oldReview+'/'+label+'-resources.json').StackResourceSummaries)assert.equal(inventory[name].find(x=>x.LogicalResourceId===r.LogicalResourceId)?.PhysicalResourceId,r.PhysicalResourceId);
 const snapshot=gatewaySnapshot(inventory),readback=inspectAdaptiveFoundationReadback(account,{host:foundationImagePins.host.platform,worker:foundationImagePins.worker.platform},snapshot);
 assert.deepEqual(readback,a('adaptive-foundation-release-20260917/verified.json').readback);dependencies(inventory,before);
 save('preflight-'+mode+'-'+randomUUID(),{at:new Date().toISOString(),snapshot,readback,inventory,baselineHash:hash(before),calls,simulation});return{s,before,inventory};
}
function localPins(){
 assert.equal(contentHash(readFileSync(join(root,'infra/lib/adaptive-host-retention.ts'))),'sha256:3a6a53267d798b565185c7b523f251c71d60f81d25b6a9198d103d9652372a74');
 const oldScope=a(oldRelease+'/scope.json'),original=a(oldRelease+'/template.redacted.json');assert.equal(hash(original),oldScope.templateHash);
 const qa=a(pin.folder+'/verification-1789598276959/verification.json');assert.equal(qa.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');
 for(const[file,digest]of Object.entries(qa.sourcePins))assert.equal(contentHash(readFileSync(join(root,file))),digest);
 return retainAdaptiveGatewayUrl(original,oldScope.templateHash).template;
}
async function main(){
 assert(['prepare','review','execute','status','verify'].includes(mode));assert.equal(process.argv.length,['prepare','execute'].includes(mode)?4:3);
 mkdirSync(dir,{recursive:true});const id=cli(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const target=localPins(),env=envFor(assume('deploy-role'));
 if(mode==='prepare'){
  assert(!existsSync(join(dir,'scope.json')),'existing prepare intent: reconcile only');const p=preflight(env),name='step14b-adaptive-retained-'+randomUUID().replaceAll('-',''),body=Buffer.from(JSON.stringify(target)),
   key=`adaptive-retained-host/${hash(target).slice(7)}-${randomUUID()}.json`,scope={at:new Date().toISOString(),name,key,baselineHash:hash(p.before),templateHash:hash(target),simulation,resourcesBefore:117,resourcesAfter:130,launchAuthorized:false};
  assert(body.length<1e6);save('scope',scope);save('template.redacted',target);save('before-inventory',p.inventory);
  const c=assume('file-publishing-role'),bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
  try{
   operation='s3:GetBucketVersioning';assert.equal((await s3.send(new GetBucketVersioningCommand({Bucket:bucket,ExpectedBucketOwner:account}))).Status,'Enabled');
   save('upload-intent',{at:new Date().toISOString(),key,hash:scope.templateHash,bytes:body.length});operation='s3:PutObject';
   const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(scope.templateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');save('upload-ack',{key,version:put.VersionId});
   operation='s3:GetObjectVersion';const get=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert.equal(get.VersionId,put.VersionId);assert.equal(get.ContentLength,body.length);assert.equal(contentHash(await get.Body!.transformToByteArray()),scope.templateHash);save('upload-verified',{key,version:put.VersionId,hash:scope.templateHash});
   assert.equal(hash(template(stack,env)),scope.baselineHash);save('create-intent',{at:new Date().toISOString(),name,templateHash:scope.templateHash});
   const r=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(put.VersionId)}`,
    '--role-arn',p.s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,'--parameters',...p.s.Parameters.map((v:any)=>`ParameterKey=${v.ParameterKey},UsePreviousValue=true`)],env);
   save('create-ack',r);console.log(JSON.stringify({created:true,name,executed:false}));
  }finally{s3.destroy();}return;
 }
 const scope=saved('scope');assert.equal(hash(target),scope.templateHash);assert.deepEqual(target,saved('template.redacted'));
 const review=()=>{
  const s=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name,'--no-include-property-values'],env);save('standard-'+randomUUID(),s);
  if(['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(s.Status)){console.log(JSON.stringify({status:s.Status}));return null;}
  const d=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',scope.name,'--include-property-values'],env);save('detailed-'+randomUUID(),d);
  for(const cs of [s,d]){assert.equal(cs.StackName,stack);assert.equal(cs.ChangeSetName,scope.name);assert.equal(cs.ChangeSetId,saved('create-ack').Id);}
  assert.deepEqual(template(stack,env,scope.name),target);const checked=reviewAdaptiveRetainedViews(s,d,target);save('review-'+randomUUID(),{at:new Date().toISOString(),scope,checked});return checked;
 };
 if(mode==='review'){const result=review();if(result)console.log(JSON.stringify({reviewPassed:true,...result}));return;}
 if(mode==='execute'){
  assert(!existsSync(join(dir,'execute-intent.json')),'uncertain execute: read-only reconciliation only');preflight(env);assert(review());
  idle(env);assert.equal(hash(template(stack,env)),scope.baselineHash);
  save('execute-intent',{at:new Date().toISOString(),name:scope.name,templateHash:scope.templateHash});
  cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',scope.name,'--client-request-token',scope.name],env);
  save('execute-ack',{at:new Date().toISOString(),name:scope.name,accepted:true});console.log(JSON.stringify({accepted:true,name:scope.name,launchAuthorized:false}));return;
 }
 const intent=saved('execute-intent'),state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0],events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents,
  recent=events.filter((e:any)=>e.ClientRequestToken===scope.name||Date.parse(e.Timestamp)>=Date.parse(intent.at));save('status-'+randomUUID(),{at:new Date().toISOString(),state,recent});
 const denied=recent.filter((e:any)=>/AccessDenied|not authorized|not authorized to perform/i.test(e.ResourceStatusReason??''));assert.equal(denied.length,0,'CloudFormation AccessDenied: '+scrub(denied));
 console.log(JSON.stringify({stack,status:state.StackStatus,failedResources:recent.filter((e:any)=>e.ResourceStatus.endsWith('_FAILED')).map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}))}));
 if(mode==='status')return;assert.equal(state.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template(stack,env)),scope.templateHash);assert.deepEqual(template(control,env),a(oldReview+'/ControlPlane-template.json'));
 const inventory=idle(env),previous=saved('before-inventory');assert.equal(inventory[stack].length,130);assert.equal(inventory[control].length,97);
 for(const name of [stack,control])for(const r of previous[name])assert.equal(inventory[name].find(x=>x.LogicalResourceId===r.LogicalResourceId)?.PhysicalResourceId,r.PhysicalResourceId,'binding reconciliation required: '+r.LogicalResourceId);
 dependencies(inventory,target);const snapshot=gatewaySnapshot(inventory);save('post-foundation-'+randomUUID(),snapshot);
 const oldSnapshot=a(oldReview+'/foundation-snapshot.json');assert.deepEqual(snapshot.alias,oldSnapshot.alias);assert.equal(snapshot.url.FunctionUrl,oldSnapshot.url.FunctionUrl);assert.deepEqual(snapshot.version,oldSnapshot.version);assert.deepEqual(snapshot.task,oldSnapshot.task);
 assert.deepEqual(snapshot.workerInlinePolicies,[]);assert.deepEqual(snapshot.workerAttachedPolicies,[]);assert.equal(snapshot.workerRole.RoleId,oldSnapshot.workerRole.RoleId);
 const snapshots:any={};for(const role of adaptiveReleaseHosts){
  const stem='Adaptive'+role[0].toUpperCase()+role.slice(1),versionArn=inventory[stack].find(r=>r.LogicalResourceId===stem+'OperationalVersion').PhysicalResourceId;
  assert.match(versionArn,new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${role}:[1-9][0-9]*$`));
  const f=cli(['lambda','get-function','--function-name',versionArn,'--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']),concurrency=cli(['lambda','get-function-concurrency','--function-name','adaptive-rho-dev-adaptive-'+role]);snapshots[role]={function:f,concurrency};
  const latest=cli(['lambda','get-function','--function-name','adaptive-rho-dev-adaptive-'+role,'--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']);
  assert.deepEqual(latest.Configuration.Environment,f.Configuration.Environment);assert.equal(latest.Code.ResolvedImageUri,f.Code.ResolvedImageUri);
  if(role!=='gateway'){
   const name='adaptive-rho-dev-adaptive-'+role,r=cli(['iam','get-role','--role-name',name]).Role;assert.deepEqual(r.AssumeRolePolicyDocument,target.Resources[stem+'Role'].Properties.AssumeRolePolicyDocument);assert(!r.PermissionsBoundary);
   const names=cli(['iam','list-role-policies','--role-name',name]).PolicyNames;assert.deepEqual(names,['AdaptiveConfiguredHostLogsOnly']);assert.deepEqual(cli(['iam','list-attached-role-policies','--role-name',name]).AttachedPolicies,[]);
   const policy=cli(['iam','get-role-policy','--role-name',name,'--policy-name',names[0]]).PolicyDocument;assert.deepEqual(policy,target.Resources[stem+'Role'].Properties.Policies[0].PolicyDocument);
   const logs=cli(['logs','describe-log-groups','--log-group-name-prefix','/adaptive-rho/dev/adaptive-'+role]).logGroups.filter((l:any)=>l.logGroupName==='/adaptive-rho/dev/adaptive-'+role);assert.equal(logs.length,1);assert.equal(logs[0].retentionInDays,7);
  }
 }
 save('configured-snapshots',snapshots);const readback=inspectAdaptiveConfiguredHosts(a(oldRelease+'/profile.redacted.json'),pin.platform,snapshots);
 save('verified',{at:new Date().toISOString(),scope,readback,calls,allExistingResourceIdsPreserved:true,oldAliasAndTaskPreserved:true,existingWorkflowLogicPreserved:true,inspectedIdle:true,launchAuthorized:false});console.log(scrub({verified:true,...readback}));
}
main().catch((e:any)=>{const error=(e.stderr?.toString()||e.message).replace(/https?:\/\/\S+/g,'<URL_REDACTED>'),failure={at:new Date().toISOString(),mode,operation,calls,error,stopped:true};if(existsSync(dir))save('STOPPED-'+mode+'-'+randomUUID(),failure);console.error(scrub(failure));process.exitCode=1;});
