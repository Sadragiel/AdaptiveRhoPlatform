/** Exact approved emergency stop after observed generation observer failure.
 * No retry, refund, reset, IAM/deploy or new execution. Refuse any changed scope. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';import {identifyScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const dir=resolve(__dirname,'../../artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/operator');assert(existsSync(join(dir,'RUN_APPROVAL.md')));
const packet=JSON.parse(readFileSync(join(dir,'packet.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account)),identity=identifyScientificOperatorPlanV2(packet.plan),campaign=packet.plan.budget.launch.campaignId;
assert.equal(identity.planHash,'sha256:99dcdedcb760e6fe004295eb6bc8cc59ce19dc293674129aa8c42a5f0834847a');
let operation='local';const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(n:string,v:any){const f=openSync(join(dir,n),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[]){operation=a.slice(0,2).join(':');const s=execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:4e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return s.trim()?JSON.parse(s):{};}
async function main(){
 const who=cli(['sts','get-caller-identity']);assert.equal(who.Account,account);assert.match(who.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 assert(!existsSync(join(dir,'emergency-cancel-intent.json'))&&!existsSync(join(dir,'emergency-stop-parent-intent.json')),'existing emergency intent; reconcile without replay');
 const parent=cli(['stepfunctions','describe-execution','--execution-arn',identity.executionArn]);assert.equal(parent.input,identity.input);assert.equal(parent.status,'RUNNING');
 const childArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-observer:obs-`+contentHash(Buffer.from(JSON.stringify([campaign,'generation']))).slice(7);
 const child=cli(['stepfunctions','describe-execution','--execution-arn',childArn,'--query','{status:status,input:input,executionArn:executionArn}']);assert.equal(child.status,'FAILED');assert.equal(child.executionArn,childArn);
 const request=JSON.parse(child.input);assert.equal(request.executionArn,identity.executionArn);assert.equal(request.stage,'generation');assert.equal(JSON.parse(request.body).experiment_id,campaign);
 const c=cli(['configure','export-credentials','--format','process']);
 const raw=new DynamoDBClient({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken},requestHandler:{connectionTimeout:2000,requestTimeout:15000}}),ddb=DynamoDBDocumentClient.from(raw),store=new ScientificCampaignStoreV2(ddb,'adaptive-rho-dev-control-metadata');
 try{
  const before=await store.inspect(campaign);assert.equal(before.registration.configurationHash,packet.plan.budget.launch.configurationHash);assert.equal(before.state.cancelled,false);assert.equal(before.state.attempts.length,1);
  const attempt=before.state.attempts[0];assert.equal(attempt.stage,'generation');assert(attempt.stopped&&attempt.taskArn);
  const tasks=cli(['ecs','describe-tasks','--cluster','adaptive-rho-dev-execution','--tasks',attempt.taskArn]);assert(!tasks.failures?.length);assert.equal(tasks.tasks.length,1);assert.equal(tasks.tasks[0].lastStatus,'STOPPED');
  save('emergency-cancel-intent.json',{at:new Date().toISOString(),campaign,planHash:packet.planHash,parent:identity.executionArn,failedChild:childArn,reason:'Observer FAILED; generation task already STOPPED; cancel future work without refund.'});
  operation='dynamodb:TransactWriteItems cancel exact campaign';await store.cancel(campaign);save('emergency-cancel-ack.json',{at:new Date().toISOString(),campaign,cancelled:true});
  const after=await store.inspect(campaign);assert.equal(after.state.cancelled,true);assert.equal(after.state.reservedMicroUsd,before.state.reservedMicroUsd);
  save('emergency-stop-parent-intent.json',{at:new Date().toISOString(),executionArn:identity.executionArn,planHash:packet.planHash});
  cli(['stepfunctions','stop-execution','--execution-arn',identity.executionArn,'--error','BoundedObserverFailure','--cause','Approved emergency stop: observer FAILED; no retry or replacement run.']);save('emergency-stop-parent-ack.json',{at:new Date().toISOString(),accepted:true});
  const stopped=cli(['stepfunctions','describe-execution','--execution-arn',identity.executionArn,'--query','{status:status,stopDate:stopDate,executionArn:executionArn}']);assert.equal(stopped.status,'ABORTED');
  save('emergency-stop-verified.json',{at:new Date().toISOString(),campaign,cancelled:true,reservationUnchanged:true,parent:stopped,generationTaskAlreadyStopped:true,newRun:false});console.log('Scoped emergency stop PASS: campaign cancelled, parent ABORTED, existing task already STOPPED; no refund/new run.');
 }finally{raw.destroy();}
}
main().catch((e:any)=>{const f={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-emergency-'+randomUUID()+'.json',f);console.error(scrub(f));process.exitCode=1;});
