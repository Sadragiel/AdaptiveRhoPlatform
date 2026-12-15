/** Explicit rollback recovery only; no skip list, deployment, funding or runs. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';import {contentHash} from '../lib/cloud-worker-contract.js';
import {createRequire} from 'node:module';
// Use the YAML parser bundled with our pinned CDK library; bootstrap templates
// are commonly YAML even though the AWS CLI response envelope is JSON.
const yaml=createRequire(require.resolve('aws-cdk-lib/package.json'))('yaml');
const [mode,account,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);assert(['inspect','continue','status'].includes(mode));
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56'),out=join(dir,'rollback-recovery');
assert(existsSync(join(dir,'ROLLBACK_RECOVERY_APPROVAL.md')));mkdirSync(out,{recursive:true});
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account)),scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v))),scope=load(join(dir,'deployment-retention/scope.json'));
const stack='AdaptiveRhoPlatform-dev-ExecutionPlane',role=`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,run=randomUUID();let operation='local';
function save(n:string,v:any){const f=openSync(join(out,n),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[],env=process.env){operation=a.slice(0,2).join(':');const r=execFileSync('aws',[...a,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return r.trim()?JSON.parse(r):{};}
const op=(a:string[])=>cli([...a,'--profile','adaptive-rho-deploy']);
function main(){
 const id=op(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','renewal-rollback-recovery','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(state.RoleARN,`arn:aws:iam::${account}:role/${role}`);
 const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;save(`state-${run}.json`,{at:new Date().toISOString(),state,events});
 if(mode==='status'){
  assert(existsSync(join(out,'continue-intent.json')));const intent=load(join(out,'continue-intent.json'));
  const failures=events.filter((e:any)=>(e.ClientRequestToken===intent.token||Date.parse(e.Timestamp)>=Date.parse(intent.at))&&(/FAILED/.test(e.ResourceStatus)||/AccessDenied|not authorized/i.test(e.ResourceStatusReason??''))).map((e:any)=>({id:e.LogicalResourceId,status:e.ResourceStatus,reason:e.ResourceStatusReason}));
  assert.equal(failures.length,0,JSON.stringify(failures));assert(['UPDATE_ROLLBACK_IN_PROGRESS','UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS','UPDATE_ROLLBACK_COMPLETE'].includes(state.StackStatus));
  console.log(state.StackStatus);if(state.StackStatus==='UPDATE_ROLLBACK_COMPLETE'&&!existsSync(join(out,'rollback-status-complete.json')))save('rollback-status-complete.json',{at:new Date().toISOString(),status:state.StackStatus,baselineVerified:false});return;
 }
 assert.equal(state.StackStatus,'UPDATE_ROLLBACK_FAILED');
 const policyArn=`arn:aws:iam::${account}:policy/AdaptiveRhoCampaignRenewalCfnDeployment`,attached=op(['iam','list-attached-role-policies','--role-name',role]);assert(attached.AttachedPolicies.some((p:any)=>p.PolicyArn===policyArn));
 const policy=op(['iam','get-policy','--policy-arn',policyArn]),version=op(['iam','get-policy-version','--policy-arn',policyArn,'--version-id',policy.Policy.DefaultVersionId]);assert.deepEqual(version.PolicyVersion.Document,load(join(root,'docs/aws/step14b-campaign-renewal-cfn-policy.json')));
 save(`permission-${run}.json`,{at:new Date().toISOString(),policy,version});
 for(const kind of ['a','b']){const arn=`arn:aws:iam::${account}:policy/adaptive-rho-dev-scientific-controller-${kind}`,metadata=op(['iam','get-policy','--policy-arn',arn]),v=op(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.Policy.DefaultVersionId]);save(`controller-${kind}-before-${run}.json`,{at:new Date().toISOString(),metadata,version:v});}
 for(const status of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns,[]);
 for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion'])assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 const get=(pk:string,sk:string)=>op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item;
 assert.equal(get('EXECUTION_GLOBAL','CAPACITY')?.active?.N,'0');for(const prefix of ['SCIENTIFIC_CAMPAIGN','ADMISSION'])assert.equal(get(prefix+'#'+scope.grant.campaignId,'STATE'),undefined);
 const control=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane'],env).Stacks[0];assert.equal(control.StackStatus,'UPDATE_COMPLETE');
 const original=cli(['cloudformation','get-template','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane','--template-stage','Original'],env).TemplateBody;assert.equal(hash(typeof original==='string'?JSON.parse(original):original),scope.reviews.ControlPlane.baselineHash);
 // Inspect the deployed CDK role's declared CloudFormation actions without
 // assuming the CFN execution role or granting any extra operator permissions.
 const raw=cli(['cloudformation','get-template','--stack-name','CDKToolkit','--template-stage','Original'],env).TemplateBody,bootstrap=typeof raw==='string'?yaml.parse(raw):raw;
 save(`bootstrap-permission-source-${run}.json`,bootstrap);
 const statements=Object.values(bootstrap.Resources).filter((r:any)=>r.Type==='AWS::IAM::Role'&&JSON.stringify(r.Properties.RoleName).includes('deploy-role')).flatMap((r:any)=>(r.Properties.Policies??[]).flatMap((p:any)=>p.PolicyDocument.Statement));
 const matching=statements.filter((s:any)=>s.Effect==='Allow'&&!s.Condition&&[s.Action].flat().some((a:string)=>['*','cloudformation:*','cloudformation:ContinueUpdateRollback'].includes(a))&&s.Resource==='*');
 assert(matching.length,'ContinueUpdateRollback permission not established from live bootstrap role');
 save(`preflight-${run}.json`,{at:new Date().toISOString(),state:state.StackStatus,controllerPoliciesBackedUp:true,idle:true,matchingBootstrapStatements:matching});
 if(mode==='inspect'){console.log('Recovery inspection PASS; policies backed up; no mutation');return;}
 assert(!existsSync(join(out,'continue-intent.json')),'existing recovery intent; status/reconciliation only');
 assert.equal(cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0].StackStatus,'UPDATE_ROLLBACK_FAILED');
 const token='step14b-renewal-recovery-'+randomUUID().replaceAll('-','');save('continue-intent.json',{at:new Date().toISOString(),stack,roleArn:state.RoleARN,token,resourcesToSkip:[],backupRun:run});
 cli(['cloudformation','continue-update-rollback','--stack-name',stack,'--client-request-token',token],env);
 save('continue-ack.json',{at:new Date().toISOString(),token,accepted:true});console.log('ContinueUpdateRollback accepted; no resources skipped');
}
try{main();}catch(e:any){const f={at:new Date().toISOString(),mode,operation,error:e?.stderr?.toString()||e.message,stopped:true};save(`STOPPED-${run}.json`,f);console.error(scrub(f));process.exitCode=1;}
