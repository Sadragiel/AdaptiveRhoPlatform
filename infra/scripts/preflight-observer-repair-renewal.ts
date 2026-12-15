/** Read-only bounded preflight for this approved packet. No mutation API.
 * First API error stops; simulation denials are grouped, not bypassed. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {renewalTaskIds,resolveRenewalValue,assertTaskTemplateSubset} from '../lib/scientific-task-retention-v2.js';
const [mode,account,...extra]=process.argv.slice(2);assert(['baseline','permissions','inspection-policy','tasks'].includes(mode));assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266');
const oldDir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
assert(existsSync(join(dir,'APPROVAL.md')));
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const m=read(join(dir,'manifest.json')),run=randomUUID(),evidence:any={at:new Date().toISOString(),mode,campaign:m.campaign,awsWrites:0,checks:[]};
let operation='local',resource='';
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(name:string,v:any){const fd=openSync(join(dir,name),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const s=execFileSync('aws',[...args,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return s.trim()?JSON.parse(s):{};}
const op=(a:string[])=>cli([...a,'--profile','adaptive-rho-deploy']);
function checkpoint(label:string,value:any){evidence.checks.push({label,value});save(`preflight-${mode}-${run}-${evidence.checks.length}.json`,{...evidence,complete:false});console.log(label+' PASS');}
function baseline(){
 resource='CDK deploy role';const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','observer-repair-read-only','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const templates:any={};
 for(const plane of ['ExecutionPlane','ControlPlane']){
  resource='AdaptiveRhoPlatform-dev-'+plane;const expected=m.baseline[plane];
  const state=cli(['cloudformation','describe-stacks','--stack-name',resource],env).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');
  assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
  const raw=cli(['cloudformation','get-template','--stack-name',resource,'--template-stage','Original'],env).TemplateBody;
  const t=typeof raw==='string'?JSON.parse(raw):raw;assert.equal(contentHash(Buffer.from(JSON.stringify(t))),expected.sha256);assert.deepEqual(t,read(join(oldDir,expected.path)));
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',resource],env).StackResourceSummaries;
  assert.equal(resources.length,Object.keys(t.Resources).length);templates[plane]=t;checkpoint(plane,{state,templateHash:expected.sha256,resources});
 }
 for(const status of ['RUNNING','PENDING']){resource='adaptive-rho-dev-execution';assert.deepEqual(op(['ecs','list-tasks','--cluster',resource,'--desired-status',status]).taskArns,[]);}
 for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion']){
  resource=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`;assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',resource,'--status-filter','RUNNING']).executions,[]);
 }
 const get=(pk:string,sk:string)=>{resource='adaptive-rho-dev-control-metadata/'+pk+'/'+sk;return op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item;};
 assert.equal(get('EXECUTION_GLOBAL','CAPACITY')?.active?.N,'0');checkpoint('idle',{running:0,pending:0,workflows:0,globalActive:0});
 const old=get('SCIENTIFIC_CAMPAIGN#'+m.oldCampaign,'STATE');assert.equal(contentHash(Buffer.from(old.canonical.S)),old.digest.S);const oldState=JSON.parse(old.canonical.S);
 assert.equal(oldState.state.cancelled,true);assert.equal(oldState.state.reservedMicroUsd,973440);checkpoint('old-campaign-cancelled',{campaign:m.oldCampaign,cancelled:true,reservedMicroUsd:973440});
 for(const prefix of ['SCIENTIFIC_CAMPAIGN','ADMISSION'])assert.equal(get(prefix+'#'+m.campaign,'STATE'),undefined);checkpoint('new-campaign-absent',{campaign:m.campaign});
 const t=templates.ExecutionPlane;
 for(const [kind,last]of Object.entries({Validator:2,Finalizer:3,Observer:2,Dispatcher:4,Controller:3})){
  resource='adaptive-rho-dev-scientific-'+kind.toLowerCase();const versions=op(['lambda','list-versions-by-function','--function-name',resource]).Versions;
  assert.equal(Math.max(...versions.filter((v:any)=>v.Version!=='$LATEST').map((v:any)=>Number(v.Version))),last);
  const live=op(['lambda','get-function','--function-name',resource,'--query','{Configuration:Configuration,Concurrency:Concurrency,ImageUri:Code.ResolvedImageUri}']);const p=t.Resources['ScientificV2'+kind+'Function'].Properties;
  assert.equal(live.Configuration.State,'Active');assert.equal(live.Configuration.LastUpdateStatus,'Successful');assert.deepEqual(live.Configuration.Environment.Variables,p.Environment.Variables);assert.equal(live.Concurrency?.ReservedConcurrentExecutions,p.ReservedConcurrentExecutions);
  checkpoint(kind+'-versions',{versions,live});
 }
 for(const [id,last]of Object.entries({ScientificV2FinalizerCompanion:2,ScientificV2ObserverWorkflow:2,ScientificV2LaunchWorkflow:3})){
  const p=t.Resources[id].Properties;resource=`arn:aws:states:us-east-1:${account}:stateMachine:${p.StateMachineName}`;
  const versions=op(['stepfunctions','list-state-machine-versions','--state-machine-arn',resource]).stateMachineVersions;
  assert.equal(Math.max(...versions.map((v:any)=>Number(v.stateMachineVersionArn.split(':').at(-1)))),last);
  const live=op(['stepfunctions','describe-state-machine','--state-machine-arn',resource]);assert.equal(live.status,'ACTIVE');assert.equal(live.type,'STANDARD');assert.deepEqual(JSON.parse(live.definition),p.Definition);checkpoint(id+'-versions',{versions,live});
 }
 for(const kind of ['Generation','Evaluation','Training','Selection','Execution','Reduction','Validator','Finalizer','FinalizerCompanion','Observer','Dispatcher','ObserverWorkflow','LaunchWorkflow']){
  const id='ScientificV2'+kind+'Role',p=t.Resources[id].Properties;resource=p.RoleName;const policies=[];
  for(const expected of p.Policies){const actual=op(['iam','get-role-policy','--role-name',resource,'--policy-name',expected.PolicyName]);assert.deepEqual(actual.PolicyDocument,expected.PolicyDocument);policies.push(actual);}
  checkpoint(id,{roleName:resource,policies});
 }
 for(const id of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB']){
  const p=t.Resources[id].Properties;resource=`arn:aws:iam::${account}:policy/${p.ManagedPolicyName}`;
  const metadata=op(['iam','get-policy','--policy-arn',resource]).Policy,version=op(['iam','get-policy-version','--policy-arn',resource,'--version-id',metadata.DefaultVersionId]).PolicyVersion;
  assert.deepEqual(version.Document,p.PolicyDocument);checkpoint(id,{metadata,version});
 }
}
function permissions(){
 const policyArn=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformCampaignRenewalPublication`;resource=policyArn;
 const attachments=op(['iam','list-attached-role-policies','--role-name','AdaptiveRhoPlatformDeploymentRole']).AttachedPolicies;assert(attachments.some((p:any)=>p.PolicyArn===policyArn));
 const metadata=op(['iam','get-policy','--policy-arn',policyArn]).Policy,version=op(['iam','get-policy-version','--policy-arn',policyArn,'--version-id',metadata.DefaultVersionId]).PolicyVersion;
 const oldPublication=read(join(root,'docs/aws/step14b-campaign-renewal-publication-policy.json')),proposalPath=join(root,'docs/aws/step14b-observer-repair-publication-policy.proposed.json');
 assert([oldPublication,...(existsSync(proposalPath)?[read(proposalPath)]:[])].some(d=>JSON.stringify(d)===JSON.stringify(version.Document)),'publication policy drift');checkpoint('active-publication-policy',{attachments,metadata,version});
 const bucket=`arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1`,results:any[]=[];
 function simulate(label:string,actions:string[],resources:string[],contexts:any[]=[]){
  resource=resources.join(',');const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},{ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'},...contexts];
  const response=op(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names',...actions,'--resource-arns',...resources,'--context-entries',JSON.stringify(context)]);assert(!response.IsTruncated);
  const rows=response.EvaluationResults.flatMap((e:any)=>e.ResourceSpecificResults?.length?e.ResourceSpecificResults.map((r:any)=>({action:e.EvalActionName,resource:r.EvalResourceName,decision:r.EvalResourceDecision,missing:[...new Set([...(e.MissingContextValues??[]),...(r.MissingContextValues??[])])]})):[{action:e.EvalActionName,resource:e.EvalResourceName,decision:e.EvalDecision,missing:e.MissingContextValues??[]}]);
  assert.equal(rows.length,actions.length*resources.length);const pairs=new Set(actions.flatMap(a=>resources.map(r=>a+'\n'+r)));for(const r of rows)assert(pairs.delete(r.action+'\n'+r.resource));assert.equal(pairs.size,0);
  results.push({label,context,response,rows});save(`permissions-${run}-${results.length}.json`,results.at(-1));console.log(label+': '+rows.filter((r:any)=>r.decision==='allowed').length+'/'+rows.length+' allowed');
 }
 const newKeys=m.settings.map((s:any)=>s.key);const probePlan=`scientific-v2/launch-plans/${m.campaign}/${'0'.repeat(64)}.json`;
 simulate('settings-and-plan-shape',['s3:GetObject','s3:GetObjectVersion','s3:PutObject'],[...newKeys,probePlan].map(k=>bucket+'/'+k),[{ContextKeyName:'s3:if-none-match',ContextKeyValues:['*'],ContextKeyType:'string'}]);
 for(const [i,key]of [...newKeys,probePlan].entries())simulate('list-prefix-'+i,['s3:ListBucket'],[bucket],[{ContextKeyName:'s3:prefix',ContextKeyValues:[key],ContextKeyType:'string'}]);
 simulate('versioning',['s3:GetBucketVersioning'],[bucket]);
 simulate('validator-image-publication',['ecr:DescribeRepositories','ecr:ListImages','ecr:DescribeImages','ecr:BatchGetImage','ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'],[`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`],[{ContextKeyName:'ecr:ImageTag',ContextKeyValues:[m.imageTag],ContextKeyType:'string'}]);
  simulate('ecr-auth',['ecr:GetAuthorizationToken'],['*']);
 simulate('new-campaign-read-only-inspection',['dynamodb:GetItem'],[`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`],[{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['SCIENTIFIC_CAMPAIGN#'+m.campaign],ContextKeyType:'stringList'}]);
 simulate('new-admission-read-only-inspection',['dynamodb:GetItem'],[`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`],[{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['ADMISSION#'+m.campaign],ContextKeyType:'stringList'}]);
 const denied=results.flatMap(x=>x.rows.filter((r:any)=>r.decision!=='allowed'||r.missing.length).map((r:any)=>({check:x.label,...r})));
 save(`permissions-complete-${run}.json`,{at:new Date().toISOString(),complete:true,denied,allAllowed:denied.length===0,awsWrites:0,planProbeIsSynthetic:true,actualPlanNeedsSeparateCheck:true,activePolicy:metadata});
 if(denied.length){process.exitCode=2;console.log('Publication permission gate BLOCKED; no AWS mutation attempted.');}
}
function inspectionPolicy(){
 resource=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformCampaignRenewalReadOnly`;
 const attachments=op(['iam','list-attached-role-policies','--role-name','AdaptiveRhoPlatformDeploymentRole']).AttachedPolicies;assert(attachments.some((p:any)=>p.PolicyArn===resource));
 const metadata=op(['iam','get-policy','--policy-arn',resource]).Policy,version=op(['iam','get-policy-version','--policy-arn',resource,'--version-id',metadata.DefaultVersionId]).PolicyVersion;
 const old=read(join(root,'docs/aws/step14b-campaign-renewal-inspection-policy.json')),proposal=read(join(root,'docs/aws/step14b-observer-repair-inspection-policy.proposed.json'));
 assert([old,proposal].some(d=>JSON.stringify(d)===JSON.stringify(version.Document)),'inspection policy drift');checkpoint('active-inspection-policy',{attachments,metadata,version});
}
function tasks(){
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','observer-repair-task-read','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 resource='AdaptiveRhoPlatform-dev-ExecutionPlane';const raw=cli(['cloudformation','get-template','--stack-name',resource,'--template-stage','Original'],env).TemplateBody,t=typeof raw==='string'?JSON.parse(raw):raw;
 assert.equal(contentHash(Buffer.from(JSON.stringify(t))),m.baseline.ExecutionPlane.sha256);const resources=cli(['cloudformation','list-stack-resources','--stack-name',resource],env).StackResourceSummaries;
 const plan=read(join(dir,'publication/launch-plan.redacted.json'));evidence.tasks=[];
 for(const logical of renewalTaskIds){const arn=resources.find((r:any)=>r.LogicalResourceId===logical)?.PhysicalResourceId;assert(arn);resource=arn;
  const actual=op(['ecs','describe-task-definition','--task-definition',arn]);assert.equal(actual.taskDefinition.status,'ACTIVE');assert.equal(actual.taskDefinition.taskDefinitionArn,arn);assert(JSON.stringify(plan).includes(arn));
  const expected=resolveRenewalValue(t.Resources[logical].Properties,t,resources,account);assertTaskTemplateSubset(expected,actual.taskDefinition);assert.equal(t.Resources[logical].DeletionPolicy,'Retain');assert.equal(t.Resources[logical].UpdateReplacePolicy,'Retain');
  evidence.tasks.push({logical,arn,actual,expected});checkpoint(logical,{arn,active:true,configurationVerified:true});
 }
}
try{const id=op(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);checkpoint('identity',id);
 if(mode==='baseline')baseline();else if(mode==='permissions')permissions();else if(mode==='tasks')tasks();else inspectionPolicy();save(`preflight-${mode}-complete-${run}.json`,{...evidence,complete:true,completedAt:new Date().toISOString(),permissionGatePassed:mode==='permissions'?process.exitCode!==2:undefined});
}catch(e:any){const failure={...evidence,operation,resource,error:e?.stderr?.toString()||e.message,complete:false,stopped:true};save(`STOPPED-${mode}-${run}.json`,failure);console.error(scrub({operation,resource,error:failure.error,stopped:true}));process.exitCode=1;}
