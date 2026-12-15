/** Exact R3 authority: sequential change-set execution, read-only status/verify.
 * No publication, funding, invocation, IAM edit, deletion or automatic replay. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {refreshLaunchParentTransportV2} from '../lib/scientific-launch-refresh-v2.js';
const root=resolve(__dirname,'../..'),directory=join(root,'artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985');
const [mode,plane,account,inventoryRelative]=process.argv.slice(2);assert.equal(process.argv.length,6);
assert(['execute','status','verify'].includes(mode));assert(['ExecutionPlane','ControlPlane'].includes(plane));assert.match(account,/^[0-9]{12}$/);
const inventory=resolve(root,inventoryRelative);assert(inventory.startsWith(join(root,'artifacts/step14b/launch-r1-inventory-')));
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));let operation='local';
const scope=read(join(directory,'scope.json')),r=scope.reviews[plane],stack=`AdaptiveRhoPlatform-dev-${plane}`,target=read(join(directory,plane+'.redacted.json'));
assert.equal(scope.reviews.ExecutionPlane.name,'step14b-r2-execution-81ecf9e292a847cd82ea9eede02611e9');
assert.equal(scope.reviews.ControlPlane.name,'step14b-r2-control-773f9797663148928c336a905c1db32c');assert.equal(hash(target),r.templateHash);
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const out=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return out.trim()?JSON.parse(out):{};}
const operator=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function main(){
 assert(existsSync(join(inventory,'complete.json')));
 const id=operator(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=operator(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','step14b-r3-deploy','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const template=(name:string,change?:string)=>{const t=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(change?['--change-set-name',change]:[])],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;};
 const state=()=>cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
 const idle=()=>{
  for(const s of ['RUNNING','PENDING'])assert.equal(operator(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',s]).taskArns.length,0);
  for(const p of ['ExecutionPlane','ControlPlane'])for(const item of read(join(inventory,p+'-resources.redacted.json')).filter((x:any)=>x.ResourceType==='AWS::StepFunctions::StateMachine'))assert.equal(operator(['stepfunctions','list-executions','--state-machine-arn',item.PhysicalResourceId,'--status-filter','RUNNING']).executions.length,0);
 };
 const config=(kind:string,version:string)=>operator(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-'+kind,'--qualifier',version,'--query','Configuration']);
 if(mode==='execute'){
  assert(!existsSync(join(directory,plane+'-r3-execute-intent.json')),'intent exists: reconcile read-only, never replay');
  assert(scope.deadline>Math.floor(Date.now()/1000)+7200,'candidate has less than two hours remaining');
  assert(Date.now()-Date.parse(read(join(inventory,'complete.json')).completedAt)<1800000,'fresh inventory required');
  if(plane==='ControlPlane')assert(existsSync(join(directory,'ExecutionPlane-r3-verified.json')),'verify execution first');
  for(const p of ['ExecutionPlane','ControlPlane'])assert.equal(hash(template(`AdaptiveRhoPlatform-dev-${p}`)),p==='ExecutionPlane'&&plane==='ControlPlane'?scope.reviews[p].templateHash:scope.reviews[p].baselineHash);
  const s=state();assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(s.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',r.name],env);assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);
  const changes=cs.Changes.map((x:any)=>x.ResourceChange);assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),[...r.added,...r.modified,...r.implicitRetainedReplacement].sort());
  for(const x of changes){assert.equal(x.ResourceType,target.Resources[x.LogicalResourceId].Type);assert.equal(x.Action,r.added.includes(x.LogicalResourceId)?'Add':'Modify');if(r.implicitRetainedReplacement.includes(x.LogicalResourceId)){assert(['Conditional','True'].includes(x.Replacement));assert.equal(target.Resources[x.LogicalResourceId].UpdateReplacePolicy,'Retain');}else if(x.Action==='Modify')assert.equal(x.Replacement,'False');}
  assert.equal(hash(template(stack,r.name)),r.templateHash);idle();
  const cf=read(join(inventory,'cdk-hnb659fds-cfn-exec-role-ACCOUNT-us-east-1-policies.json')).policies.find((p:any)=>p.metadata?.Policy?.PolicyName==='AdaptiveRhoLaunchCfnDeployment');assert(cf);
  for(const grant of read(join(root,'docs/aws/step14b-r1-cfn-read-additions.json')))assert(cf.version.PolicyVersion.Document.Statement.some((x:any)=>hash(x)===hash(grant)));
  const publication=operator(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','step14b-r3-object-inspect','--duration-seconds','900']).Credentials;
  const pubEnv={...process.env,AWS_ACCESS_KEY_ID:publication.AccessKeyId,AWS_SECRET_ACCESS_KEY:publication.SecretAccessKey,AWS_SESSION_TOKEN:publication.SessionToken};
  const published=read(join(directory,plane+'-verified.json'));
  const objects=[{key:published.key,version:published.version,sha256:r.templateHash.slice(7),bytes:Buffer.byteLength(JSON.stringify(target))},...read(join(root,'docs/aws/step14b-launch-r1-publication.json')).objects.map((x:any)=>({key:x.key,version:x.version_id,sha256:x.sha256,bytes:x.bytes}))];
  for(const object of objects){const head=cli(['s3api','head-object','--bucket',`cdk-hnb659fds-assets-${account}-us-east-1`,'--key',object.key,'--version-id',object.version,'--checksum-mode','ENABLED','--expected-bucket-owner',account],pubEnv);assert.equal(head.VersionId,object.version);assert.equal(head.ContentLength,object.bytes);assert.equal(head.ChecksumSHA256,Buffer.from(object.sha256,'hex').toString('base64'));}
  const campaign=JSON.parse(read(join(directory,'ExecutionPlane.redacted.json')).Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS).campaignId;
  for(const [prefix,sk]of [['SCIENTIFIC_CAMPAIGN','STATE'],['ADMISSION','STATE'],['SCIENTIFIC_VALIDATOR_GRANT','VALIDATOR_GRANT'],['SCIENTIFIC_OBSERVER_GRANT','OBSERVER_GRANT'],['SCIENTIFIC_LAUNCH_GRANT','LAUNCH_GRANT']]){
   const row=operator(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+'#'+campaign},sk:{S:sk}}),'--consistent-read','--projection-expression','pk,sk']);assert(!row.Item,'campaign already registered/funded');
  }
  if(plane==='ControlPlane'){const d=config('dispatcher','3'),e=read(join(directory,'ExecutionPlane.redacted.json'));assert.equal(d.State,'Active');assert.equal(d.CodeSha256,e.Resources.ScientificV2WindowDispatcherVersion.Properties.CodeSha256);assert.deepEqual(d.Environment.Variables,e.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables);}
  assert(scope.deadline>Math.floor(Date.now()/1000)+7200);
  const fd=openSync(join(directory,plane+'-r3-execute-intent.json'),'wx',0o600);try{writeSync(fd,scrub({name:r.name,time:new Date().toISOString(),templateHash:r.templateHash}));fsyncSync(fd);}finally{closeSync(fd);}
  cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',r.name,'--client-request-token',r.name],env);
  save(plane+'-r3-execute-ack.json',{name:r.name,time:new Date().toISOString(),accepted:true});console.log(scrub({name:r.name,accepted:true,runtimeInvoked:false}));return;
 }
 assert(existsSync(join(directory,plane+'-r3-execute-intent.json')));const s=state(),intent=read(join(directory,plane+'-r3-execute-intent.json'));
 const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;
 const failed=events.filter((e:any)=>(e.ClientRequestToken===r.name||Date.parse(e.Timestamp)>=Date.parse(intent.time))&&(/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??'')));
 if(failed.length){save(plane+'-r3-failed-events-'+randomUUID()+'.json',failed);throw Error('CloudFormation failure: '+JSON.stringify(failed.map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}))));}
 console.log(scrub({stack,status:s.StackStatus}));if(mode==='status')return;
 assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(hash(template(stack)),r.templateHash);
 const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries,old=read(join(inventory,plane+'-resources.redacted.json'));
 assert.equal(resources.length,Object.keys(target.Resources).length);
 for(const item of old){const actual=resources.find((x:any)=>x.LogicalResourceId===item.LogicalResourceId);assert(actual);if(!r.implicitRetainedReplacement.includes(item.LogicalResourceId))assert.equal(actual.PhysicalResourceId,item.PhysicalResourceId);}
 save(plane+'-r3-resources-'+randomUUID()+'.json',resources);
 if(plane==='ExecutionPlane'){
  for(const [kind,v,logical,ver]of [['controller','2','ScientificV2ControllerFunction','ScientificV2WindowControllerVersion'],['dispatcher','3','ScientificV2DispatcherFunction','ScientificV2WindowDispatcherVersion']]){
   const f=config(kind,v),p=target.Resources[logical].Properties;assert.equal(f.Version,v);assert.equal(f.State,'Active');assert.equal(f.CodeSha256,target.Resources[ver].Properties.CodeSha256);assert.equal(f.MemorySize,p.MemorySize);assert.equal(f.Timeout,p.Timeout);assert.deepEqual(f.Environment.Variables,p.Environment.Variables);assert.equal(f.Role,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${kind}`);assert.equal(resources.find((x:any)=>x.LogicalResourceId===ver).PhysicalResourceId,f.FunctionArn);save(kind+'-r3-config.json',f);
  }
  for(const [kind,v]of [['controller','1'],['dispatcher','2']])assert.deepEqual(config(kind,v),read(join(inventory,kind+'-function.redacted.json')).Configuration);
  const flow=operator(['stepfunctions','describe-state-machine','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:2`]);assert.equal(flow.status,'ACTIVE');assert.equal(flow.type,'STANDARD');assert.deepEqual(JSON.parse(flow.definition),target.Resources.ScientificV2LaunchWorkflow.Properties.Definition);assert.equal(resources.find((x:any)=>x.LogicalResourceId==='ScientificV2LaunchWorkflowVersion').PhysicalResourceId,flow.stateMachineArn);save('launch-r3-config.json',flow);
  const prior=operator(['stepfunctions','describe-state-machine','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`]);assert.deepEqual(JSON.parse(prior.definition),JSON.parse(read(join(inventory,'ScientificV2LaunchWorkflow-workflow.redacted.json')).definition));
 }else{
  const before=read(join(inventory,'ScientificV2Workflow80641A01-workflow.redacted.json')),definition=JSON.parse(before.definition),oldArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:2`;
  const expected=refreshLaunchParentTransportV2(definition,hash(definition),oldArn,oldArn.replace(/:2$/,':3')),actual=operator(['stepfunctions','describe-state-machine','--state-machine-arn',before.stateMachineArn]);assert.equal(actual.status,'ACTIVE');assert.deepEqual(JSON.parse(actual.definition),expected);assert.equal(actual.roleArn,before.roleArn);save('parent-r3-config-'+randomUUID()+'.json',actual);
  const name=read(join(inventory,'adaptive-rho-dev-scientific-v2-workflow-policies.json')).inline.PolicyNames;assert.equal(name.length,1);
  const previousPolicies=read(join(inventory,'adaptive-rho-dev-scientific-v2-workflow-policies.json'));
  const expectedPolicy=structuredClone(previousPolicies.policies.find((p:any)=>p.PolicyName===name[0]).PolicyDocument);
  const entries=expectedPolicy.Statement.filter((s:any)=>s.Resource===oldArn&&s.Effect==='Allow'&&JSON.stringify(s.Action)===JSON.stringify(['lambda:InvokeFunction']));
  assert.equal(entries.length,1);assert.deepEqual(entries[0].Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1'}});entries[0].Resource=oldArn.replace(/:2$/,':3');
  const policy=operator(['iam','get-role-policy','--role-name','adaptive-rho-dev-scientific-v2-workflow','--policy-name',name[0]]);assert.deepEqual(policy.PolicyDocument,expectedPolicy);save('parent-r3-policy.json',policy);
 }
 idle();save(plane+'-r3-verified.json',{name:r.name,verifiedAt:new Date().toISOString(),templateHash:r.templateHash,status:s.StackStatus,runtimeInvoked:false});console.log(scrub({plane,verified:true}));
}
try{main();}catch(e:any){const fail={operation,error:e?.stderr?.toString()||e.message,stopped:true};save('R3-STOPPED-'+randomUUID()+'.json',fail);console.error(scrub(fail));process.exitCode=1;}
