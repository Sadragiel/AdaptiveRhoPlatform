/** Read-only gate for the explicit task-retention extension. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync,existsSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';import {renewalTaskIds,resolveRenewalValue,assertTaskTemplateSubset,taskRuntimeConfiguration} from '../lib/scientific-task-retention-v2.js';
const [account,recovery,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);assert(recovery===undefined||recovery==='rollback-recovery');
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56'),out=join(dir,'deployment-retention');mkdirSync(out,{recursive:true});
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account)),scope=load(join(dir,'deployment/scope.json')),target=load(join(dir,'deployment/ExecutionPlane.redacted.json'));
if(recovery){assert(existsSync(join(dir,'ROLLBACK_RECOVERY_APPROVAL.md')));assert.equal(load(join(dir,'rollback-recovery/rollback-status-complete.json')).status,'UPDATE_ROLLBACK_COMPLETE');}
const run=randomUUID(),evidence:any={at:new Date().toISOString(),tasks:[],previews:{},readOnly:true};let operation='local';
function save(name:string,v:any){const f=openSync(join(out,name),'wx',0o600);try{writeSync(f,JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[],env=process.env){operation=a.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...a,'--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}}));}
const op=(a:string[])=>cli([...a,'--profile','adaptive-rho-deploy']);
try{
 const id=op(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const credentials=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,'--role-session-name','task-retention-inspect','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:credentials.AccessKeyId,AWS_SECRET_ACCESS_KEY:credentials.SecretAccessKey,AWS_SESSION_TOKEN:credentials.SessionToken};
 for(const p of ['ExecutionPlane','ControlPlane']){const r=scope.reviews[p];const s=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-'+p],env).Stacks[0];assert.equal(s.StackStatus,recovery&&p==='ExecutionPlane'?'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');
  const raw=cli(['cloudformation','get-template','--stack-name',s.StackName,'--template-stage','Original'],env).TemplateBody,base=typeof raw==='string'?JSON.parse(raw):raw;assert.equal(contentHash(Buffer.from(JSON.stringify(base))),r.baselineHash);
  if(recovery){evidence.previews[p]={baselineHash:r.baselineHash,status:s.StackStatus,usedChangeSetNotReplayed:true};continue;}
  const normal=cli(['cloudformation','describe-change-set','--stack-name',s.StackName,'--change-set-name',r.name],env),detailed=cli(['cloudformation','describe-change-set','--stack-name',s.StackName,'--change-set-name',r.name,'--include-property-values'],env);
  for(const v of [normal,detailed]){assert.equal(v.Status,'CREATE_COMPLETE');assert.equal(v.ExecutionStatus,'AVAILABLE');assert(!v.NextToken);}
  evidence.previews[p]={normal,detailed};save(`previews-${p}-${run}.json`,evidence.previews[p]);
 }
 const resources=cli(['cloudformation','list-stack-resources','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane'],env).StackResourceSummaries;
 const plan=load(join(dir,'publication/launch-plan.redacted.json'));
 for(const logical of renewalTaskIds){const physical=resources.find((r:any)=>r.LogicalResourceId===logical);assert(physical);
  const actual=op(['ecs','describe-task-definition','--task-definition',physical.PhysicalResourceId]);assert.equal(actual.taskDefinition.status,'ACTIVE');assert.equal(actual.taskDefinition.taskDefinitionArn,physical.PhysicalResourceId);
  const expected=resolveRenewalValue(target.Resources[logical].Properties,target,resources,account);assertTaskTemplateSubset(expected,actual.taskDefinition);
  assert(JSON.stringify(plan).includes(physical.PhysicalResourceId),'old published plan no longer pins task');
  if(recovery){const frozen=load(join(out,'scope.json')),previous=load(join(out,frozen.taskInventory)).tasks.find((x:any)=>x.logical===logical);assert(previous);assert.equal(previous.arn,physical.PhysicalResourceId);assert.deepEqual(taskRuntimeConfiguration(actual.taskDefinition),taskRuntimeConfiguration(previous.actual.taskDefinition));}
  evidence.tasks.push({logical,arn:physical.PhysicalResourceId,expected,actual});save(`tasks-${run}-${evidence.tasks.length}.json`,evidence);console.log(logical+' ACTIVE/config PASS');
 }
 save(`inspection-complete-${run}.json`,{...evidence,completedAt:new Date().toISOString(),complete:true});console.log('Task retention inspection PASS');
}catch(e:any){const f={...evidence,operation,error:e?.stderr?.toString()||e.message,stopped:true};save(`STOPPED-${run}.json`,f);console.error(JSON.stringify({operation,error:f.error,stopped:true}).replaceAll(account,'<ACCOUNT_ID>'));process.exitCode=1;}
