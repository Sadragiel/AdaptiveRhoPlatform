/** Read-only budget evidence. Not a spend reservation, cost estimate or launch.
 * Stop on first AWS error. No Cost Explorer calls, retries or alternate identity. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {inspectScientificBudgetEvidenceV2} from '../lib/scientific-budget-evidence-v2.js';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const directory=resolve(__dirname,'../../artifacts/step14b/budget-readiness-'+randomUUID());mkdirSync(directory);
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,value:unknown)=>writeFileSync(join(directory,name),scrub(value),{flag:'wx'});
let operation='local';
function read(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[
 ...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',timeout:30000,maxBuffer:2e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 console.log(JSON.stringify({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);assert.equal(identity.Account,account);
 assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const summaries=[];
 for(const name of ['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd']){
  const result=read(['budgets','describe-budget','--account-id',account,'--budget-name',name]);
  save(name+'.json',result);const b=result.Budget;assert.equal(b.BudgetName,name);
  // The user-approved scientific preflight window is twenty-four hours. Keep it
  // explicit here; never inherit a library default which could silently make
  // the operational gate stricter or looser after an upgrade.
  const validated=inspectScientificBudgetEvidenceV2(result,name==='AdaptiveRhoPlatform-Monthly-20USD'?'account':'dev',Math.floor(Date.now()/1000),86400);
  const summary={name,limit:b.BudgetLimit,spend:b.CalculatedSpend,lastUpdated:b.LastUpdatedTime,
   period:b.TimePeriod,filters:b.CostFilters,costTypes:b.CostTypes,validated};
  summaries.push(summary);console.log(scrub(summary));
 }
 save('complete.json',{observedAt:new Date().toISOString(),summaries,readOnly:true,
  launchAuthorized:false,fullCostWorksheetComplete:false,note:'Budget data may lag billing; this is not a real-time hard spending cap.'});
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
