/** One separately approved daily-budget change. No replay of a recorded intent. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';

const root=resolve(__dirname,'../..');
const base='artifacts/research-fast-path/adaptive-stage5-replay-20261127-proposal';
const out=join(root,'artifacts/research-fast-path/adaptive-stage5-daily-budget-amendment-20261127');
const manifestHash='sha256:c97bfa7b9137620a7de9e41b98cd6416f4ce7234316a368609a3236c97b91467';
const packetHash='sha256:0cda2ae2fcedaa1acb0f8819ea2373a5c3e8e9bdf603aaebc35a4cde212d5612';
const campaign='v2-adaptive-e2e-20261127210000', budgetName='My Budget';
const oldLimit=1_000_000,newLimit=1_250_000,threshold=293_760;
const read=(name:string)=>readFileSync(join(root,base,name));
const [mode,...extra]=process.argv.slice(2);
assert(extra.length===0&&(mode==='apply'||mode==='status'));
assert.equal(contentHash(read('manifest.json')),manifestHash);
assert.equal(contentHash(read('qualified-packet.json')),packetHash);
const manifest=JSON.parse(read('manifest.json').toString());
const proposal=read('proposal.json');
assert.equal(contentHash(proposal),manifest.proposalSha256);
const p=JSON.parse(proposal.toString());
assert.equal(p.targetCampaign,campaign);
assert.equal(p.ledger.parent+p.ledger.child,newLimit-threshold);
const packet=JSON.parse(read('qualified-packet.json').toString());
assert.equal(packet.context.campaignId,campaign);
const account=packet.context.account as string;
assert.match(account,/^\d{12}$/);
const baseArgs=['--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager','--no-cli-auto-prompt'];
function cli(args:string[]){
 const raw=execFileSync('aws',[...args,...baseArgs],{
  encoding:'utf8',windowsHide:true,timeout:40_000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],
  env:{...process.env,AWS_MAX_ATTEMPTS:'1'},
 }).trim();
 return raw?JSON.parse(raw):null;
}
const readBudget=()=>cli(['budgets','describe-budget','--account-id',account,'--budget-name',budgetName]).Budget;
const save=(name:string,value:unknown)=>writeFileSync(join(out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
const load=(name:string)=>JSON.parse(readFileSync(join(out,name),'utf8'));
function money(value:unknown){
 assert(typeof value==='string'&&/^\d{1,8}(\.\d{1,6})?$/.test(value));
 const [whole,fraction='']=value.split('.');
 return Number(whole)*1e6+Number(fraction.padEnd(6,'0'));
}
function observed(b:any){
 assert.equal(b.BudgetName,budgetName);
 assert.equal(b.BudgetType,'COST');
 assert.equal(b.TimeUnit,'DAILY');
 assert.deepEqual(b.CostFilters,{});
 assert.equal(b.BudgetLimit.Unit,'USD');
 assert.equal(b.CalculatedSpend?.ActualSpend?.Unit,'USD');
 assert.equal(b.HealthStatus?.Status,'HEALTHY');
 return {limit:money(b.BudgetLimit.Amount),actual:money(b.CalculatedSpend.ActualSpend.Amount)};
}
function configuration(b:any){
 const {CalculatedSpend,LastUpdatedTime,HealthStatus,...rest}=b;
 assert.deepEqual(Object.keys(rest).sort(),
  ['BudgetLimit','BudgetName','BudgetType','CostFilters','CostTypes','TimePeriod','TimeUnit']);
 return rest;
}
function readback(intent:any){
 const after=readBudget(),a=observed(after),expected={...intent.newBudget,BudgetLimit:{Amount:a.limit,Unit:'USD'}};
 assert.deepEqual({...configuration(after),BudgetLimit:{Amount:a.limit,Unit:'USD'}},expected);
 // AWS Budgets can reset CalculatedSpend to zero immediately after UpdateBudget.
 const spendPossiblyReset=a.actual===0&&intent.observedBeforeMicroUsd>0;
 return {observedLimitMicroUsd:a.limit,observedActualMicroUsd:a.actual,spendPossiblyReset,
  dailyGatePass:a.limit===newLimit&&!spendPossiblyReset&&a.actual<=threshold};
}
if(mode==='status'){
 const intent=load('intent.json');
 assert.equal(intent.packetHash,packetHash);
 console.log(JSON.stringify({status:'READ_ONLY_RECONCILIATION',campaign,...readback(intent),awsWrites:0}));
 process.exit(0);
}
assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_MANIFEST_HASH,manifestHash);
assert.equal(process.env.RESEARCH_FAST_PATH_DAILY_BUDGET_AMENDMENT,'MY-BUDGET-1.00-TO-1.25');
assert(!existsSync(out),'existing budget journal requires read-only reconciliation');
const identity=cli(['sts','get-caller-identity']);
assert.equal(identity.Account,account);
assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const before=readBudget(),b=observed(before);
assert.equal(b.limit,oldLimit);
assert(b.actual<=threshold,'proposed daily ceiling would not cover the observed spend');
const newBudget={...configuration(before),BudgetLimit:{Amount:'1.25',Unit:'USD'}};
mkdirSync(out);
save('new-budget.json',newBudget);
const intent={operation:'budgets:UpdateBudget',campaign,manifestHash,packetHash,budgetName,
 beforeLimitMicroUsd:oldLimit,afterLimitMicroUsd:newLimit,observedBeforeMicroUsd:b.actual,
 newThresholdMicroUsd:threshold,newBudget,at:new Date().toISOString()};
save('intent.json',intent);
try{
 cli(['budgets','update-budget','--account-id',account,'--new-budget','file://'+join(out,'new-budget.json')]);
}catch(error){
 const stderr=String((error as {stderr?:string}).stderr??'');
 const denied=/AccessDenied|Unauthorized/i.test(stderr);
 const result={status:denied?'ACCESS_DENIED':'UPDATE_RESPONSE_UNCONFIRMED',at:new Date().toISOString()};
 save('stopped.json',result);
 console.error(JSON.stringify(result));
 process.exit(1);
}
save('response.json',{status:'ACKNOWLEDGED',at:new Date().toISOString()});
const verified=readback(intent);
assert.equal(verified.observedLimitMicroUsd,newLimit,'amended budget limit not confirmed');
save('completion.json',{operation:'budgets:UpdateBudget',campaign,budgetName,...verified,awsWrites:1,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS_BUDGET_LIMIT_READBACK',campaign,...verified,awsWrites:1}));
