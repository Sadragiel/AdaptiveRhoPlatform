/** Read-only exact two-Budget refresh for the inactive-retained-Lambda repair.
 * No STS, Cost Explorer, IAM or workload calls; no retries. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {inspectScientificBudgetEvidenceV2} from '../lib/scientific-budget-evidence-v2.js';

assert([3,4].includes(process.argv.length),'usage: <account-id> [prior-evidence-directory]');
const account=process.argv[2];assert.match(account,/^[0-9]{12}$/);
const root=resolve(__dirname,'../..'),directory=join(root,'artifacts/step14b','budget-readiness-'+randomUUID());
mkdirSync(directory,{recursive:true});
const prior=process.argv[3]?resolve(root,process.argv[3]):undefined;
if(prior)assert(relative(join(root,'artifacts/step14b'),prior).split(/[\\/]/)[0]!=='..','prior evidence outside step14b');
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,value:unknown)=>writeFileSync(join(directory,name),scrub(value)+'\n',{flag:'wx'});
const names=['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd'] as const;
try{
  const now=Math.floor(Date.now()/1000),summaries=[],results:any[]=[];
  for(const name of names){
    const priorPath=prior&&join(prior,name+'.json');
    const raw=priorPath&&existsSync(priorPath)?readFileSync(priorPath,'utf8'):
      execFileSync('aws',['budgets','describe-budget','--account-id',account,'--budget-name',name,
        '--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{
        encoding:'utf8',timeout:30000,maxBuffer:2e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
        env:{...process.env,AWS_MAX_ATTEMPTS:'1'},
      });
    const result=JSON.parse(raw);
    assert.equal(result.Budget?.BudgetName,name);save(name+'.json',result);
    results.push(result);
  }
  for(const [index,result] of results.entries()){
    const name=names[index],scope=name===names[0]?'account':'dev';
    const validated=inspectScientificBudgetEvidenceV2(result,scope,now,86400);
    summaries.push({name,limit:result.Budget.BudgetLimit,spend:result.Budget.CalculatedSpend,
      lastUpdated:result.Budget.LastUpdatedTime,period:result.Budget.TimePeriod,
      filters:result.Budget.CostFilters,costTypes:result.Budget.CostTypes,validated});
  }
  const complete={schemaVersion:'14B.post-repair-budget-readiness.1',observedAt:new Date(now*1000).toISOString(),
    summaries,readOnly:true,launchAuthorized:false,fullCostWorksheetComplete:false,awsReadCalls:2,awsWrites:0,
    note:'Budget data may lag billing; this is not a real-time hard spending cap.'};
  save('complete.json',complete);
  console.log(JSON.stringify({status:'PASS_READ_ONLY_POST_REPAIR_BUDGETS',
    directory:relative(root,directory).replaceAll('\\','/'),observedAt:complete.observedAt,awsReadCalls:2,awsWrites:0},null,2));
}catch(error:any){
  const failure={schemaVersion:'14B.post-repair-budget-readiness-stopped.1',operation:'budgets:describe-budget',
    error:error?.stderr?.toString()||error?.message,stopped:true,readOnly:true,awsWrites:0};
  save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;
}
