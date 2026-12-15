/** Bounded read-only AWS contract check for final stabilization. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,openSync,readFileSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {dirname,resolve} from 'node:path';

const [account,campaign,sourceRoutingRelative,outRelative,reservationRaw,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account,/^[0-9]{12}$/);assert.match(campaign,/^v2-adaptive-e2e-[0-9]{14}$/);
// The approved 999440 value is an upper bound, not the debit of every run.
// Admission must use the exact deterministic plan reservation or the live
// ledger is conservatively double-charged for money this campaign cannot use.
const campaignReservedMicroUsd=reservationRaw===undefined?999440:Number(reservationRaw);
assert(Number.isSafeInteger(campaignReservedMicroUsd)&&campaignReservedMicroUsd>0&&campaignReservedMicroUsd<=999440,'exact campaign reservation outside approved bound');
const root=resolve(process.cwd(),'..'),inside=(relative:string)=>{assert(relative&&!relative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(relative));const path=resolve(root,relative);assert(path.startsWith(root));return path;};
const out=inside(outRelative),sourceRoutingPath=inside(sourceRoutingRelative);assert(!existsSync(out));mkdirSync(dirname(out),{recursive:true});
const sourceRoutingBytes=readFileSync(sourceRoutingPath),sourceRouting=JSON.parse(sourceRoutingBytes.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
let awsCalls=0;const aws=(args:string[])=>{awsCalls++;const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return text?JSON.parse(text):{};};
const identity=aws(['sts','get-caller-identity']);assert.equal(identity.Account,account);
const stackNames=['AdaptiveRhoPlatform-dev-ControlPlane','AdaptiveRhoPlatform-dev-ExecutionPlane'];
const stacks=Object.fromEntries(stackNames.map(name=>{const s=aws(['cloudformation','describe-stacks','--stack-name',name]).Stacks[0];assert.equal(s.StackStatus,'UPDATE_COMPLETE');return[name,{status:s.StackStatus,stackId:s.StackId}];}));
const ecs=Object.fromEntries(['RUNNING','PENDING'].map(status=>{const tasks=aws(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns;assert.deepEqual(tasks,[]);return[status,tasks.length];}));
const stateMachines=['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion','adaptive-rho-dev-adaptive-controller'];
const workflows=Object.fromEntries(stateMachines.map(name=>{const executions=aws(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','10']).executions;assert.deepEqual(executions,[]);return[name,0];}));
const key=(pk:string,sk:string)=>JSON.stringify({pk:{S:pk},sk:{S:sk}}),table='adaptive-rho-dev-control-metadata';
for(const [pk,sk]of [[`SCIENTIFIC_CAMPAIGN#${campaign}`,'STATE'],[`ADMISSION#${campaign}`,'STATE'],[`SCIENTIFIC_VALIDATOR_GRANT#${campaign}`,'VALIDATOR_GRANT'],[`SCIENTIFIC_OBSERVER_GRANT#${campaign}`,'OBSERVER_GRANT'],[`SCIENTIFIC_LAUNCH_GRANT#${campaign}`,'LAUNCH_GRANT'],[`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`,'BINDING']])assert.equal(aws(['dynamodb','get-item','--table-name',table,'--key',key(pk,sk),'--consistent-read']).Item,undefined,`${pk} already exists`);
const ledger=aws(['dynamodb','get-item','--table-name',table,'--key',key('MONTH#2026-11','EXECUTION_RESERVATIONS'),'--consistent-read']).Item;assert(ledger,'November ledger missing');
const reserved=Number(ledger.reserved_micro_usd?.N??ledger.reservedMicroUsd?.N),cap=Number(ledger.cap_micro_usd?.N??ledger.capMicroUsd?.N);assert(Number.isSafeInteger(reserved)&&Number.isSafeInteger(cap));assert(reserved+campaignReservedMicroUsd<=cap,'monthly ledger lacks campaign headroom');
const budgets=aws(['budgets','describe-budgets','--account-id',account]).Budgets.map((b:any)=>({name:b.BudgetName,limitUsd:Number(b.BudgetLimit.Amount),actualUsd:Number(b.CalculatedSpend.ActualSpend.Amount)}));
const dev=budgets.find((b:any)=>b.name==='adaptive-rho-dev-monthly-5usd'),overall=budgets.find((b:any)=>b.name==='AdaptiveRhoPlatform-Monthly-20USD'),reservationUsd=campaignReservedMicroUsd/1e6;assert(dev&&overall);assert.equal(dev.limitUsd,15);assert(dev.actualUsd+reservationUsd<=15);assert(overall.actualUsd+reservationUsd<=overall.limitUsd);
const expectedRuntime={validator:sourceRouting.profile.validator.functionArn,finalizer:sourceRouting.profile.completion.finalizerArn,
 controller:sourceRouting.binding.launch.controllerArn,observer:sourceRouting.binding.launch.observerPlan.functionArn,
 dispatcher:sourceRouting.binding.dispatcher.dispatcherArn};
const runtime={};for(const [name,arn]of Object.entries(expectedRuntime)){assert.match(String(arn),new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${name}:[1-9][0-9]*$`));const f=aws(['lambda','get-function','--function-name',String(arn)]).Configuration;assert.equal(f.State,'Active');assert.equal(f.Version,String(arn).split(':').at(-1));(runtime as any)[name]={arn,state:f.State,version:f.Version};}
const expectedWorkflows={observer:sourceRouting.binding.launch.observerPlan.workflowVersionArn,launch:sourceRouting.binding.launch.workflowArn};
const workflowVersions={};for(const [name,arn]of Object.entries(expectedWorkflows)){assert.match(String(arn),new RegExp(`^arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${name}:[1-9][0-9]*$`));const state=aws(['stepfunctions','describe-state-machine','--state-machine-arn',String(arn)]);assert.equal(state.stateMachineArn,arn);assert.equal(state.status,'ACTIVE');(workflowVersions as any)[name]={arn,status:state.status};}
const evidence={schemaVersion:'research-fast-path.final-preflight.2',status:'PASS',capturedAt:new Date().toISOString(),account,campaign,callerArn:identity.Arn,stacks,ecs,workflows,targetIdentity:'ABSENT',ledger:{reservedMicroUsd:reserved,capMicroUsd:cap,headroomMicroUsd:cap-reserved,campaignReservedMicroUsd},budgets,runtime,workflowVersions,sourceRoutingSha256:`sha256:${createHash('sha256').update(sourceRoutingBytes).digest('hex')}`,awsCalls,awsWrites:0};
const body=Buffer.from(JSON.stringify(evidence,null,2)+'\n'),fd=openSync(out,'wx',0o600);try{writeSync(fd,body);fsyncSync(fd);}finally{closeSync(fd);}const digest=`sha256:${createHash('sha256').update(body).digest('hex')}`;
console.log(JSON.stringify({status:'PASS',campaign,preflightSha256:digest,awsCalls,awsWrites:0,output:out},null,2));
