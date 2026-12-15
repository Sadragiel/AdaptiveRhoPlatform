/** Exact IAM-START-REPAIR approval. No generic deployment or workload commands.
 * Intent-before-write; one attempt; read-only reconciliation on uncertainty. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchScientificVersionStartPoliciesV2,assertScientificVersionStartPoliciesV2,reviewScientificStartRepairChangeSetV2,reviewScientificStartRepairDependenciesV2} from '../lib/scientific-start-policy-v2.js';
const [mode,account,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account??'',/^[0-9]{12}$/);
assert(['preflight','prepare','review','review-dependencies','diagnose','execute','execute-dependencies','status','verify'].includes(mode));
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157');
const name='step14b-iam-start-repair-06e368c853e94e09ae5e08c80504e157',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const review=load(join(dir,'review.redacted.json')),target=load(join(dir,'ExecutionPlane.redacted.json'));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v))),scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
assert.equal(hash(target),review.patchedTemplateHash);assert(existsSync(join(dir,'APPROVAL.md')));assertScientificVersionStartPoliciesV2(target);
let operation='local';
function save(file:string,v:any){const fd=openSync(join(dir,file),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
const operator=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,key=`scientific-v2/iam-start-repair/${name}/${review.patchedTemplateHash.slice(7)}.json`;
async function main(){
 const id=operator(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const assume=(kind:string)=>operator(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-us-east-1`,'--role-session-name','iam-start-repair-'+mode,'--duration-seconds','900']).Credentials;
 const c=assume('deploy-role'),env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const template=(change?:string)=>{const t=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;};
 const state=()=>{const s=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);return s;};
 function idle(){
  for(const status of ['RUNNING','PENDING'])assert.deepEqual(operator(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns,[]);
  for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion'])assert.deepEqual(operator(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
  const row=operator(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'EXECUTION_GLOBAL'},sk:{S:'CAPACITY'}}),'--consistent-read']);assert.equal(row.Item?.active?.N,'0');
 }
 function rolePolicies(expected:any){
  const results=[];
  for(const logical of review.modified){const p=expected.Resources[logical].Properties;
   for(const policy of p.Policies){const actual=operator(['iam','get-role-policy','--role-name',p.RoleName,'--policy-name',policy.PolicyName]);assert.deepEqual(actual.PolicyDocument,policy.PolicyDocument,'active IAM drift');results.push(actual);}
  }return results;
 }
 function executionRights(){
  const role=`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,arn=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformCloudFormationExecutionDev`;
  assert(operator(['iam','list-attached-role-policies','--role-name',role]).AttachedPolicies.some((p:any)=>p.PolicyArn===arn));
  const metadata=operator(['iam','get-policy','--policy-arn',arn]);
  const policy=operator(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.Policy.DefaultVersionId]);
  const grant=policy.PolicyVersion.Document.Statement.find((s:any)=>s.Sid==='ManageSynthesizedDevRoles');assert(grant&&grant.Effect==='Allow'&&!grant.Condition);
  assert.equal(grant.Resource,'arn:aws:iam::*:role/adaptive-rho-dev-*');
  for(const a of ['iam:PutRolePolicy','iam:GetRolePolicy','iam:GetRole'])assert(grant.Action.includes(a));
  return {policy:arn,version:metadata.Policy.DefaultVersionId,grant};
 }
 function preflight(){
  const s=state();assert.equal(s.StackStatus,'UPDATE_COMPLETE');const before=template();assert.equal(hash(before),review.baselineHash,'live baseline drift');
  const patch=patchScientificVersionStartPoliciesV2(before,review.baselineHash);assert.deepEqual(patch.template,target);
  const roles=rolePolicies(before),rights=executionRights();idle();
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries;
  assert.equal(resources.length,Object.keys(target.Resources).length);
  const result={observedAt:new Date().toISOString(),baselineHash:hash(before),targetHash:hash(target),stack:s,resources,roles,rights,idle:true};
  save('preflight-'+randomUUID()+'.json',result);return result;
 }
 function runtimeDependencies(resources:any[]){
  const functions=[],workflows=[];
  const omit=(v:any,fields:string[])=>Object.fromEntries(Object.entries(v).filter(([k])=>!fields.includes(k)));
  for(const kind of ['Dispatcher','Observer']){
   const logical=`ScientificV2${kind}Function`,properties=target.Resources[logical].Properties;
   const versions=resources.filter(r=>r.ResourceType==='AWS::Lambda::Version'&&target.Resources[r.LogicalResourceId]?.Properties.FunctionName?.Ref===logical);
   assert(versions.length>0);const latest=[...versions].sort((a,b)=>Number(b.PhysicalResourceId.split(':').at(-1))-Number(a.PhysicalResourceId.split(':').at(-1)))[0];
   for(const version of [null,...versions]){
    const arn=version?.PhysicalResourceId??properties.FunctionName;
    const got=operator(['lambda','get-function','--function-name',arn,'--query','{Configuration:Configuration,Concurrency:Concurrency}']),f=got.Configuration;
    assert.equal(f.State,'Active');assert(!f.LastUpdateStatus||f.LastUpdateStatus==='Successful');
    assert.equal(f.Role,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${kind.toLowerCase()}`);
    assert.equal(f.CodeSha256,target.Resources[(version??latest).LogicalResourceId].Properties.CodeSha256);
    if(!version){
     for(const field of ['Runtime','Handler','MemorySize','Timeout','Architectures','EphemeralStorage','LoggingConfig','TracingConfig'])assert.deepEqual(f[field],properties[field],`Lambda ${field} drift`);
     assert.deepEqual(f.Environment?.Variables,properties.Environment?.Variables);assert.equal(got.Concurrency?.ReservedConcurrentExecutions,properties.ReservedConcurrentExecutions);
    }
    functions.push({arn,configuration:omit(f,['LastModified','RevisionId','State','StateReason','StateReasonCode','LastUpdateStatus','LastUpdateStatusReason','LastUpdateStatusReasonCode']),concurrency:got.Concurrency??null});
   }
  }
  for(const logical of ['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion']){
   const properties=target.Resources[logical].Properties;
   const versions=resources.filter(r=>r.ResourceType==='AWS::StepFunctions::StateMachineVersion'&&target.Resources[r.LogicalResourceId]?.Properties.StateMachineArn?.Ref===logical);
   assert(versions.length>0);
   const roleId=properties.RoleArn['Fn::GetAtt'][0],roleName=target.Resources[roleId].Properties.RoleName;
   for(const version of [null,...versions]){
    const arn=version?.PhysicalResourceId??`arn:aws:states:us-east-1:${account}:stateMachine:${properties.StateMachineName}`;
    const f=operator(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);
    assert.equal(f.status,'ACTIVE');assert.equal(f.type,'STANDARD');assert.equal(f.roleArn,`arn:aws:iam::${account}:role/${roleName}`);
    const parsed=JSON.parse(f.definition);
    if(!version){assert.deepEqual(parsed,properties.Definition,'workflow logic drift');assert.deepEqual(f.loggingConfiguration,properties.LoggingConfiguration&&{level:properties.LoggingConfiguration.Level,includeExecutionData:properties.LoggingConfiguration.IncludeExecutionData});assert.deepEqual(f.tracingConfiguration,{enabled:properties.TracingConfiguration.Enabled});}
    workflows.push({arn,configuration:{...omit(f,version?[]:['revisionId','updateDate']),definition:parsed}});
   }
  }
  return {functions,workflows};
 }
 async function verifyPublishedTemplate(){
  const pub=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
  try{const receipt=load(join(dir,'upload-verified.json'));assert.equal(receipt.key,key);assert.equal(receipt.sha256,review.patchedTemplateHash);
   operation='s3:GetObjectVersion existing repair template';const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:receipt.version,ExpectedBucketOwner:account}));
   assert.equal(got.VersionId,receipt.version);assert.equal(got.ContentLength,Buffer.byteLength(JSON.stringify(target)));assert.equal(contentHash(await got.Body!.transformToByteArray()),review.patchedTemplateHash);
  }finally{s3.destroy();}
 }
 function checkChangeSet(dependencies=false){
  if(dependencies)assert(existsSync(join(dir,'DEPENDENCIES_APPROVAL.md')),'explicit dependency approval required');
  const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],env);
  save('change-set-description-'+randomUUID()+'.json',cs);
  if(cs.Status!=='CREATE_COMPLETE'){save('change-set-status-'+randomUUID()+'.json',cs);assert.notEqual(cs.Status,'FAILED',cs.StatusReason);console.log(scrub({status:cs.Status,name}));return null;}
  let changes:any;
  if(dependencies){const normal=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name],env);save('change-set-normal-'+randomUUID()+'.json',normal);changes=reviewScientificStartRepairDependenciesV2(normal,cs);}
  else changes=reviewScientificStartRepairChangeSetV2(cs);
  const current=state();assert.equal(cs.StackId,current.StackId);assert.equal(cs.ChangeSetName,name);
  // DescribeChangeSet does not expose RoleARN; verify the submitted role and
  // the stack's existing execution role instead of testing an absent field.
  const submitted=load(join(dir,'create-intent.json'));assert.equal(submitted.roleArn,current.RoleARN);
  assert.equal(cs.ChangeSetId,load(join(dir,'create-ack.json')).Id);
  assert.deepEqual(cs.Tags??[],current.Tags??[]);assert.deepEqual(cs.NotificationARNs??[],current.NotificationARNs??[]);
  assert.equal(hash(template(name)),review.patchedTemplateHash,'change-set template drift');
  save('change-set-review-'+randomUUID()+'.json',{reviewedAt:new Date().toISOString(),name,templateHash:review.patchedTemplateHash,changes,description:cs});return cs;
 }
 if(mode==='preflight'){preflight();console.log(scrub({preflight:'PASS',awsWrites:0}));return;}
 if(mode==='diagnose'){
  const before=template(),proposed=template(name),s=state();
  assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(before),review.baselineHash);assert.equal(hash(proposed),review.patchedTemplateHash);
  assert.deepEqual(patchScientificVersionStartPoliciesV2(before,review.baselineHash).template,proposed);
  const snapshots=[];
  for(const detail of [false,true]){
   const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,...(detail?['--include-property-values']:[])],env);
   save('diagnostic-description-'+randomUUID()+'.json',cs);
   snapshots.push({detail,status:cs.Status,executionStatus:cs.ExecutionStatus,changes:cs.Changes.map((x:any)=>({id:x.ResourceChange.LogicalResourceId,type:x.ResourceChange.ResourceType,action:x.ResourceChange.Action,replacement:x.ResourceChange.Replacement,details:x.ResourceChange.Details}))});
  }
  const changed=Object.keys(before.Resources).filter(k=>!isDeepStrictEqual(before.Resources[k],proposed.Resources[k]));
  const definitions=[];
  for(const logical of ['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion']){
   const properties=target.Resources[logical].Properties;
   const live=operator(['stepfunctions','describe-state-machine','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${properties.StateMachineName}`]);
   const definition=JSON.parse(live.definition),equal=isDeepStrictEqual(definition,properties.Definition);
   definitions.push({logical,status:live.status,type:live.type,equalsProposedDefinition:equal,proposedDefinitionHash:hash(properties.Definition),liveDefinitionHash:hash(definition)});
   assert(equal,'live workflow definition differs from proposed template');
  }
  const result={at:new Date().toISOString(),liveHash:hash(before),proposedHash:hash(proposed),actualTemplateChanges:changed,snapshots,definitions,executed:false};
  save('scope-diagnostic-'+randomUUID()+'.json',result);
  console.log(scrub({...result,snapshots:snapshots.map(v=>({detail:v.detail,status:v.status,executionStatus:v.executionStatus,resources:v.changes.map((x:any)=>x.id)}))}));return;
 }
 if(mode==='prepare'){
  assert(!existsSync(join(dir,'upload-intent.json'))&&!existsSync(join(dir,'create-intent.json')),'existing intent: reconcile without replay');
  const p=preflight(),pub=assume('file-publishing-role'),s3=new S3Client({region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:pub.AccessKeyId,secretAccessKey:pub.SecretAccessKey,sessionToken:pub.SessionToken}});
  const body=Buffer.from(JSON.stringify(target));assert(body.length<1000000);
  try{
   save('upload-intent.json',{at:new Date().toISOString(),key,sha256:hash(target),bytes:body.length});operation='s3:PutObject insert-only repair template';
   const uploaded=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(hash(target).slice(7),'hex').toString('base64')}));assert(uploaded.VersionId&&uploaded.VersionId!=='null');
   save('upload-ack.json',{key,version:uploaded.VersionId,sha256:hash(target),bytes:body.length});operation='s3:GetObjectVersion repair integrity';
   const checked=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:uploaded.VersionId,ExpectedBucketOwner:account}));assert.equal(checked.VersionId,uploaded.VersionId);assert.equal(checked.ContentLength,body.length);assert.equal(contentHash(await checked.Body!.transformToByteArray()),hash(target));
   save('upload-verified.json',{at:new Date().toISOString(),key,version:uploaded.VersionId,sha256:hash(target)});
   assert.equal(hash(template()),review.baselineHash);assert.equal(state().StackStatus,'UPDATE_COMPLETE');
   save('create-intent.json',{at:new Date().toISOString(),name,targetHash:hash(target),roleArn:p.stack.RoleARN});
   const result=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(uploaded.VersionId)}`,'--role-arn',p.stack.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,...(p.stack.Parameters?.length?['--parameters',...p.stack.Parameters.map((v:any)=>`ParameterKey=${v.ParameterKey},UsePreviousValue=true`)]:[])],env);
   save('create-ack.json',result);console.log(scrub({name,created:true,executed:false}));
  }finally{s3.destroy();}return;
 }
 if(mode==='review'){checkChangeSet();return;}
 if(mode==='review-dependencies'){
  const p=preflight(),cs=checkChangeSet(true);assert(cs,'change set not ready');
  const runtime=runtimeDependencies(p.resources);await verifyPublishedTemplate();
  save('dependencies-ready-'+randomUUID()+'.json',{at:new Date().toISOString(),name,runtime,awsWrites:0});
  console.log(scrub({dependenciesReady:true,functions:runtime.functions.length,workflows:runtime.workflows.length,awsWrites:0}));return;
 }
 if(mode==='execute'||mode==='execute-dependencies'){
  assert(!existsSync(join(dir,'execute-intent.json')),'execute intent exists: read-only status/verify, no replay');assert(existsSync(join(dir,'upload-verified.json'))&&existsSync(join(dir,'create-ack.json')));
  const dependencies=mode==='execute-dependencies';
  const p=preflight(),cs=checkChangeSet(dependencies);assert(cs,'change set not ready');
  const runtime=dependencies?runtimeDependencies(p.resources):null;
  await verifyPublishedTemplate();idle();
  assert.equal(hash(template()),review.baselineHash);assert.equal(state().StackStatus,'UPDATE_COMPLETE');
  save('execute-intent.json',{at:new Date().toISOString(),name,targetHash:hash(target),baselineResources:p.resources,dependenciesApproved:dependencies,runtime});
  cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,'--client-request-token',name],env);
  save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});console.log(scrub({name,accepted:true,noWorkloadInvocation:true}));return;
 }
 assert(existsSync(join(dir,'execute-intent.json')));const intent=load(join(dir,'execute-intent.json')),s=state();
 const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;
 const fresh=events.filter((e:any)=>e.ClientRequestToken===name||Date.parse(e.Timestamp)>=Date.parse(intent.at));
 const failure=fresh.filter((e:any)=>/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??''));
 save('stack-status-'+randomUUID()+'.json',{at:new Date().toISOString(),status:s.StackStatus,events:fresh});
 assert(!failure.length,'CloudFormation failure: '+JSON.stringify(failure.map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}))));
 console.log(scrub({stack,status:s.StackStatus}));if(mode==='status')return;
 assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template()),review.patchedTemplateHash);const roles=rolePolicies(target);
 const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries;
 assert.equal(resources.length,intent.baselineResources.length);
 for(const old of intent.baselineResources){const got=resources.find((r:any)=>r.LogicalResourceId===old.LogicalResourceId);assert(got);assert.equal(got.PhysicalResourceId,old.PhysicalResourceId);assert.equal(got.ResourceType,old.ResourceType);}
 const runtime=intent.dependenciesApproved?runtimeDependencies(resources):null;
 if(intent.dependenciesApproved)assert.deepEqual(runtime,intent.runtime,'runtime code/config/role/logic/version changed');
 const simulations=[];
 for(const edge of review.changes.filter((v:any)=>v.role==='ScientificV2DispatcherRole')){
  for(const qualifier of [edge.after.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'][0],'999999','LATEST',null]){
   const context:any[]=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},
    {ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['SCIENTIFIC_CAMPAIGN#v2-2052a968de7945709eff79a559fd1fe0'],ContextKeyType:'stringList'}];
   if(qualifier!==null)context.push({ContextKeyName:'states:StateMachineQualifier',ContextKeyValues:[qualifier],ContextKeyType:'stringList'});
   const result=operator(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-dispatcher`,'--action-names','states:StartExecution','--resource-arns',edge.after.Resource,'--context-entries',JSON.stringify(context)]);
   const e=result.EvaluationResults[0];assert.equal(result.EvaluationResults.length,1);assert.equal(e.EvalResourceName,edge.after.Resource);
   const expected=qualifier===edge.after.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'][0]?'allowed':'implicitDeny';
   assert.equal(e.EvalDecision,expected);if(expected==='allowed')assert.deepEqual(e.MissingContextValues??[],[]);
   simulations.push({resource:edge.after.Resource,qualifier,result});
  }
 }
 idle();save('verified.json',{at:new Date().toISOString(),name,status:s.StackStatus,templateHash:hash(target),roles,resources,runtime,simulations,idle:true,noWorkloadInvocation:true});console.log(scrub({verified:true,name,resourcesUnchanged:true,dispatcherSimulations:simulations.length}));
}
main().catch((e:any)=>{const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;});
