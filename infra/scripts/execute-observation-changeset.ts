/** Exact approved execution; no runtime invocation or permission modification. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observation-preview-20260915');
const name='step14b-observation-0514b61a9fc84c9192c22ce49ae62d43',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8')),review=read(join(dir,'review.json'));
let operation='local';
function cli(args:string[],env=process.env){operation=args.slice(0,2).join(':');const s=execFileSync('aws',[...args,'--region','us-east-1','--no-cli-pager','--output','json'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});return s.trim()?JSON.parse(s):{};}
const save=(n:string,v:any)=>writeFileSync(join(dir,n),JSON.stringify(v,null,2),{flag:'wx'});
function main(){
 const mode=process.argv[2];assert.ok(['execute','status'].includes(mode));assert.equal(process.argv.length,3);assert.equal(review.name,name);
 const id=cli(['sts','get-caller-identity','--profile','adaptive-rho-deploy']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const a=id.Account;
 const c=cli(['sts','assume-role','--profile','adaptive-rho-deploy','--role-arn',`arn:aws:iam::${a}:role/cdk-hnb659fds-deploy-role-${a}-us-east-1`,'--role-session-name','step14b-observation-execute','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const getTemplate=(extra:string[]=[])=>{const t=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',...extra],env).TemplateBody;return typeof t==='string'?JSON.parse(t):t;};
 const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
 if(mode==='status'){
 const s=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
 const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],env).StackEvents;
 const failed=events.filter((x:any)=>x.ClientRequestToken===name&&/FAILED/.test(x.ResourceStatus)).map((x:any)=>({id:x.LogicalResourceId,status:x.ResourceStatus,reason:x.ResourceStatusReason}));
 console.log(JSON.stringify({status:s.StackStatus,failed}));
 if(failed.length)throw Error('CloudFormation failure: stop and inspect reported reason');
 if(s.StackStatus==='UPDATE_COMPLETE'){
 const t=getTemplate();assert.equal(hash(t),review.templateHash);assert.equal(Object.keys(t.Resources).length,85);
 const r={name,status:s.StackStatus,templateHash:hash(t),resources:85,executed:true,runtimeInvoked:false};
 if(!existsSync(join(dir,'deployment.json')))save('deployment.json',r);console.log(JSON.stringify(r));
 }return;
 }
 assert.ok(!existsSync(join(dir,'execute-intent.json')),'execution intent exists; use status, never replay');
 const role=`cdk-hnb659fds-cfn-exec-role-${a}-us-east-1`,policy=`arn:aws:iam::${a}:policy/AdaptiveRhoObservationCfnDeployment`;
 assert.ok(cli(['iam','list-attached-role-policies','--role-name',role,'--profile','adaptive-rho-deploy']).AttachedPolicies.some((p:any)=>p.PolicyArn===policy));
 const version=cli(['iam','get-policy','--policy-arn',policy,'--profile','adaptive-rho-deploy']).Policy.DefaultVersionId;
 const actual=cli(['iam','get-policy-version','--policy-arn',policy,'--version-id',version,'--profile','adaptive-rho-deploy']).PolicyVersion.Document;
 const expected=JSON.parse(readFileSync(join(root,'docs/aws/observation-cfn-deployment-policy.json'),'utf8').replaceAll('<ACCOUNT_ID>',a));assert.deepEqual(actual,expected);
 const s=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];assert.equal(s.StackStatus,'UPDATE_COMPLETE');assert.equal(s.RoleARN,`arn:aws:iam::${a}:role/${role}`);
 const baseline=getTemplate();assert.equal(hash(baseline),review.baseline);
 const cs=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name],env);assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert.ok(!cs.NextToken);
 assert.deepEqual(cs.Changes.map((x:any)=>({id:x.ResourceChange.LogicalResourceId,type:x.ResourceChange.ResourceType,action:x.ResourceChange.Action})),review.changes);
 const proposed=getTemplate(['--change-set-name',name]);assert.equal(hash(proposed),review.templateHash);
 for(const [k,v]of Object.entries(baseline.Resources))assert.deepEqual(proposed.Resources[k],v);
 for(const k of Object.keys(baseline))if(k!=='Resources')assert.deepEqual(proposed[k],baseline[k]);
 for(const status of ['RUNNING','PENDING'])assert.equal(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status,'--profile','adaptive-rho-deploy']).taskArns.length,0);
 save('execute-intent.json',{name,templateHash:review.templateHash,policyVersion:version,time:new Date().toISOString()});
 cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,'--client-request-token',name],env);
 save('execute-ack.json',{name,accepted:true});console.log(JSON.stringify({accepted:true,name,runtimeInvoked:false}));
}
try{main();}catch(e:any){console.error(JSON.stringify({operation,error:e?.stderr?.toString()||e.message,stopped:true}));process.exitCode=1;}
