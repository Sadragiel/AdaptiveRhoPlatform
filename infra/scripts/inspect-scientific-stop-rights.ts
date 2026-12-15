/** Read-only self-policy simulation; never StopTask/StopExecution or DDB writes.
 * Synthetic execution/task IDs test scope only, not live stop success. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const directory=resolve(__dirname,'../../artifacts/step14b/stop-rights-'+randomUUID());mkdirSync(directory);
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
let operation='local';
function read(args:string[]){operation=args.slice(0,2).join(':');const output=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:8e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(output);}
try{
 console.log(JSON.stringify({directory,readOnly:true}));const id=read(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const region={ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},campaign='v2-2052a968de7945709eff79a559fd1fe0';
 const checks:any[]=[{name:'stop-task',actions:['ecs:StopTask'],resource:`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/${'0'.repeat(32)}`,context:[region,{ContextKeyName:'ecs:cluster',ContextKeyValues:[`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`],ContextKeyType:'string'}]}];
 for(const flow of ['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'])checks.push({name:flow,actions:['states:StopExecution'],resource:`arn:aws:states:us-east-1:${account}:execution:${flow}:readiness-simulation-only`,context:[region]});
 for(const [name,prefix,actions]of [['cancel-campaign','SCIENTIFIC_CAMPAIGN',['dynamodb:GetItem','dynamodb:PutItem']],['cancel-admission-fence','ADMISSION',['dynamodb:ConditionCheckItem']]] as const)checks.push({name,actions,resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,context:[region,{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:[`${prefix}#${campaign}`],ContextKeyType:'stringList'}]});
 // Current time is genuine context, never a fabricated date to bypass expiry.
 const now={ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'};
 checks.push({name:'start-parent',actions:['states:StartExecution'],resource:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-v2`,context:[region,now]});
 for(const prefix of ['ADMISSION','SCIENTIFIC_VALIDATOR_GRANT','SCIENTIFIC_OBSERVER_GRANT','SCIENTIFIC_LAUNCH_GRANT'])checks.push({name:'fund-'+prefix,actions:['dynamodb:GetItem','dynamodb:PutItem'],resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,context:[region,now,{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:[`${prefix}#${campaign}`],ContextKeyType:'stringList'}]});
 checks.push({name:'monthly-reservation',actions:['dynamodb:GetItem','dynamodb:UpdateItem'],resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,context:[region,now,{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['MONTH#2026-09'],ContextKeyType:'stringList'}]});
 const results=[];
 for(const check of checks){const result=read(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names',...check.actions,'--resource-arns',check.resource,'--context-entries',JSON.stringify(check.context)]);save(check.name+'.json',{check,result});
  for(const r of result.EvaluationResults){const summary={check:check.name,action:r.EvalActionName,decision:r.EvalDecision,missingContext:r.MissingContextValues??[]};results.push(summary);console.log(JSON.stringify(summary));}
 }
 save('complete.json',{completedAt:new Date().toISOString(),results,allAllowed:results.every(r=>r.decision==='allowed'&&r.missingContext.length===0),advisoryOnly:true,liveStopTested:false,resourcesMutated:false});
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
