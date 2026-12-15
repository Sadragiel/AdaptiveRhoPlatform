/** One-action durable recovery for a registered+funded technical campaign that
 * has never started. The only AWS mutation is one six-item DynamoDB transaction
 * that renews the exact campaign/grant/routing hash chain without debiting the
 * monthly ledger again. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {marshall,unmarshall} from '@aws-sdk/util-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planFundedScientificWindowRenewalV2} from '../lib/scientific-funded-window-renewal-v2.js';
import {ScientificOperatorFileJournalV2} from './support/scientific-operator-journal-v2.js';

const [action,directoryRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(['prepare','apply','verify','adopt'].includes(action));
assert(directoryRelative&&!directoryRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(directoryRelative));
const root=resolve(__dirname,'../..'),directory=join(root,directoryRelative),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
const campaign=JSON.parse(readFileSync(join(directory,'authority.json'),'utf8')).campaign as string;assert.match(campaign,/^v2-adaptive-e2e-[0-9]{14}$/);
const table='adaptive-rho-dev-control-metadata',profile='adaptive-rho-deploy',region='us-east-1';
const read=(name:string)=>JSON.parse(readFileSync(join(directory,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const save=(name:string,value:unknown)=>{const path=join(directory,name);assert(!existsSync(path),`record exists: ${name}`);const raw=JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}return contentHash(Buffer.from(raw));};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const keys={campaign:{pk:`SCIENTIFIC_CAMPAIGN#${campaign}`,sk:'STATE'},admission:{pk:`ADMISSION#${campaign}`,sk:'STATE'},validator:{pk:`SCIENTIFIC_VALIDATOR_GRANT#${campaign}`,sk:'VALIDATOR_GRANT'},observer:{pk:`SCIENTIFIC_OBSERVER_GRANT#${campaign}`,sk:'OBSERVER_GRANT'},launch:{pk:`SCIENTIFIC_LAUNCH_GRANT#${campaign}`,sk:'LAUNCH_GRANT'},routing:{pk:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`,sk:'BINDING'}};
function live(){return Object.fromEntries(Object.entries(keys).map(([name,key])=>{const result=cli(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify(marshall(key)),'--consistent-read']);assert(result.Item,`missing ${name}`);return[name,unmarshall(result.Item)];})) as any;}
function materialize(){
 const authority=read('authority.json'),packet=read('packet.redacted.json'),routing=read('routing.redacted.json');
 assert.equal(authority.fundedWindowRecovery,true);assert.deepEqual(authority.completedOperatorPrefix,['register','fund-validator-observer','fund-launch']);
 assert.equal(packet.plan.budget.launch.campaignId,campaign);assert.equal(packet.plan.budget.launch.deadline,authority.serviceWindow.deadline);assert.equal(packet.plan.budget.launch.rateExpiry,authority.serviceWindow.rateExpiry);
 const rows=live(),planned=planFundedScientificWindowRenewalV2(rows,{windowStart:authority.serviceWindow.issuedAt,deadline:authority.serviceWindow.deadline,rateExpiry:authority.serviceWindow.rateExpiry});
 assert.deepEqual(planned.after.routing,routing.item,'renewed routing differs from reviewed continuation');assert.deepEqual(JSON.parse(planned.after.launch.canonical),packet.plan.budget.launch,'renewed launch grant differs from operator plan');
 return{authority,packet,routing,planned};
}
function transactItems(plan:any){const put=(name:keyof typeof keys,condition:string,names:any,values:any)=>({Put:{TableName:table,Item:marshall(plan.after[name],{removeUndefinedValues:true}),ConditionExpression:condition,...(names?{ExpressionAttributeNames:names}:{}),ExpressionAttributeValues:marshall(values,{removeUndefinedValues:true})}});
 return[
  put('campaign','#revision = :revision AND digest = :digest AND canonical = :canonical',{'#revision':'revision'},{':revision':plan.before.campaign.revision,':digest':plan.before.campaign.digest,':canonical':plan.before.campaign.canonical}),
  put('admission','#kind = :kind AND registration_hash = :hash',{'#kind':'kind'},{':kind':'SCIENTIFIC_CAMPAIGN_V2',':hash':plan.before.admission.registration_hash}),
  put('validator','grant_hash = :hash AND funded = :yes AND cancelled = :no AND deadline = :deadline',null,{':hash':plan.before.validator.grant_hash,':yes':true,':no':false,':deadline':plan.before.validator.deadline}),
  put('observer','plan_hash = :hash AND validator_grant_hash = :validator AND funded = :yes AND cancelled = :no AND deadline = :deadline',null,{':hash':plan.before.observer.plan_hash,':validator':plan.before.observer.validator_grant_hash,':yes':true,':no':false,':deadline':plan.before.observer.deadline}),
  put('launch','digest = :digest AND observer_hash = :observer AND funded = :yes AND cancelled = :no',null,{':digest':plan.before.launch.digest,':observer':plan.before.launch.observer_hash,':yes':true,':no':false}),
  put('routing','digest = :digest AND #state = :sealed',{'#state':'state'},{':digest':plan.before.routing.digest,':sealed':'SEALED'}),
 ];}
async function main(){
 assert(existsSync(directory));
 if(action==='prepare'){
  const m=materialize(),document={schemaVersion:'research-fast-path.funded-window-renewal.1',campaign,createdAt:Math.floor(Date.now()/1000),oldRoutingDigest:m.planned.before.routing.digest,newRoutingDigest:m.planned.after.routing.digest,oldCampaignDigest:m.planned.before.campaign.digest,newCampaignDigest:m.planned.after.campaign.digest,operatorPlanHash:m.packet.planHash,target:m.planned.target,unchanged:m.planned.unchanged,before:m.planned.before,after:m.planned.after,transactItems:transactItems(m.planned),limits:{dynamoDbTransactions:1,dynamoDbItems:6,monthlyLedgerWrites:0,operatorMutationsRemaining:1,workflowStartsRemaining:1}};
  const proposalHash=save('funded-window-renewal.proposal.json',document);console.log(JSON.stringify({status:'PREPARED',directory:relative(root,directory).replaceAll('\\','/'),proposalHash,newRoutingDigest:document.newRoutingDigest,operatorPlanHash:document.operatorPlanHash},null,2));return;
 }
 const proposal=read('funded-window-renewal.proposal.json'),approved=process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_PROPOSAL_HASH??'';assert.equal(contentHash(Buffer.from(readFileSync(join(directory,'funded-window-renewal.proposal.json'),'utf8'))),approved,'exact funded-window proposal approval required');
 const current=live();assert.deepEqual(current,action==='apply'?proposal.before:proposal.after,'live funded chain differs from proposal');
 if(action==='apply'){
  save('funded-window-renewal.intent.json',{schemaVersion:'research-fast-path.funded-window-renewal-intent.1',campaign,proposalHash:approved,at:new Date().toISOString(),operation:'dynamodb:TransactWriteItems',items:6});
  const path=join(directory,'funded-window-renewal.transact.json'),raw=JSON.stringify(proposal.transactItems),fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
  cli(['dynamodb','transact-write-items','--transact-items',`file://${path.replaceAll('\\','/')}`]);console.log(JSON.stringify({status:'APPLY_SENT',proposalHash:approved}));return;
 }
 if(action==='verify'){assert.deepEqual(live(),proposal.after,'funded-window recovery readback mismatch');const completionHash=save('funded-window-renewal.completion.json',{schemaVersion:'research-fast-path.funded-window-renewal-completion.1',campaign,proposalHash:approved,completedAt:new Date().toISOString(),afterHashes:Object.fromEntries(Object.entries<any>(proposal.after).map(([name,row])=>[name,hash(row)])),monthlyLedgerWrites:0});console.log(JSON.stringify({status:'VERIFIED',completionHash}));return;}
 assert(action==='adopt');assert(existsSync(join(directory,'funded-window-renewal.completion.json')));assert.deepEqual(live(),proposal.after);
 const executionArn=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`;try{cli(['stepfunctions','describe-execution','--execution-arn',executionArn]);throw Error('parent execution already exists');}catch(error:any){const message=String(error?.stderr??error?.message??error);assert(message.includes('ExecutionDoesNotExist')||message.includes('does not exist'),'uncertain parent execution readback');}
 const journalPath=join(directory,'journal');assert(!existsSync(journalPath));mkdirSync(journalPath);const journal=new ScientificOperatorFileJournalV2(journalPath,campaign,proposal.operatorPlanHash),now=Math.floor(Date.now()/1000);
 for(const phase of ['register','fund-validator-observer','fund-launch'] as const){await journal.claim(phase,now);await journal.acknowledge(phase,now);}
 const adoptionHash=save('funded-window-prefix-adoption.json',{schemaVersion:'research-fast-path.funded-window-prefix-adoption.1',campaign,proposalHash:approved,operatorPlanHash:proposal.operatorPlanHash,phases:['register','fund-validator-observer','fund-launch'],exactRenewedRowsVerified:true,parentExecutionAbsent:true,awsWrites:0,adoptedAt:new Date().toISOString()});console.log(JSON.stringify({status:'ADOPTED',adoptionHash}));
}
main().catch((error:any)=>{console.error(String(error?.stderr??error?.stack??error).replaceAll(account,'<ACCOUNT_ID>'));process.exitCode=1;});
