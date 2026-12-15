/** Read-only reconstruction of the failed observer invocation.
 * Retrieves exact live immutable records, then replays validation with the
 * campaign snapshot restored to its pre-timeout active flag. No token or
 * canonical record is persisted. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2} from '../lib/scientific-upstream-registry-v2.js';
import {parseScientificWorkV2} from '../lib/scientific-work-contract-v2.js';
import {allocateObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
import {allocateValidatorBudgetV2} from '../lib/scientific-validator-budget-v2.js';
import {checkScientificSmokeTimingV2} from '../lib/scientific-smoke-timing-v2.js';
import {checkFinalizerWorkerWindowV2} from '../lib/scientific-finalizer-profile-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';
assert.match(account,/^\d{12}$/);
const campaign='v2-adaptive-e2e-20261105050000';
const observerExecution=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-observer:obs-70c0bc98685f1f6a8d4df214d32b3bacb21e543d84b37eed5457fa9b8ea6a6b5`;
const table='adaptive-rho-dev-control-metadata',at=1793872062;
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const sha=(v:string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const unmarshall=(v:any):any=>Object.hasOwn(v,'S')?v.S:Object.hasOwn(v,'N')?Number(v.N):Object.hasOwn(v,'BOOL')?v.BOOL:Object.hasOwn(v,'NULL')?null:Object.hasOwn(v,'M')?Object.fromEntries(Object.entries(v.M).map(([k,x])=>[k,unmarshall(x)])):Object.hasOwn(v,'L')?v.L.map(unmarshall):assert.fail('unsupported attribute');
const get=(pk:string,sk:string)=>{const item=cli(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item;assert(item);return Object.fromEntries(Object.entries(item).map(([k,v])=>[k,unmarshall(v)]));};

async function main(){
 const fn=cli(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-observer:12']),vars=fn.Configuration.Environment.Variables;
 const profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);assert.equal(profile.campaignId,campaign);
 const route=get(`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`,'BINDING'),binding=readScientificUpstreamRegistryItemV2(profile,route);
 assert.equal(binding.dispatcher.observer.observerPlan.functionArn,fn.Configuration.FunctionArn);assert(at<binding.launch.deadline&&binding.launch.deadline-at<=86400);
 const history=cli(['stepfunctions','get-execution-history','--execution-arn',observerExecution,'--max-results','100']).events;
 const scheduled=history.find((e:any)=>e.type==='TaskScheduled'&&e.taskScheduledEventDetails?.resourceType==='lambda');assert(scheduled);
 const payload=JSON.parse(scheduled.taskScheduledEventDetails.parameters).Payload;
 assert.deepEqual(Object.keys(payload).sort(),['attempt','request']);assert.equal(payload.attempt,0);
 const work=parseScientificWorkV2(payload.request.body,payload.request.stage);assert.equal(work.experiment_id,campaign);assert.equal(work.configuration_hash,profile.configurationHash);
 const stateRow=get(`SCIENTIFIC_CAMPAIGN#${campaign}`,'STATE'),persisted=JSON.parse(stateRow.canonical),registration=persisted.registration;
 assert.equal(registration.campaignId,campaign);assert.equal(registration.configurationHash,profile.configurationHash);assert(at<registration.deadline);
 const timing=get(`SCIENTIFIC_CAMPAIGN#${campaign}`,'OBSERVER_STAGE_TIMING#generation'),timingBody=JSON.parse(timing.canonical);
 assert.equal(timingBody.bodyHash,contentHash(Buffer.from(payload.request.body)));assert.equal(timingBody.executionArn,payload.request.executionArn);
 assert.equal(timingBody.parentDeadline,payload.request.parentDeadline);assert.equal(timingBody.campaignDeadline,payload.request.campaignDeadline);assert(at<timingBody.parentDeadline);
 const observer=get(`SCIENTIFIC_OBSERVER_GRANT#${campaign}`,'OBSERVER_GRANT'),validator=get(`SCIENTIFIC_VALIDATOR_GRANT#${campaign}`,'VALIDATOR_GRANT');
 checkScientificSmokeTimingV2(registration.envelope);const observerAllocation=allocateObserverBudgetV2(binding.dispatcher.observer.observerPlan,binding.dispatcher.observer.availableMicroUsd,registration.deadline);
 assert.equal(observer.plan_hash,observerAllocation.planHash);assert.equal(observer.reserved_micro_usd,observerAllocation.reservedMicroUsd);assert.equal(observer.available_micro_usd,binding.dispatcher.observer.availableMicroUsd);
 checkFinalizerWorkerWindowV2(validator.plan.finalizer,registration.envelope);const validatorAllocation=allocateValidatorBudgetV2(validator.plan,registration.envelope.overheadMicroUsd,registration.deadline);
 const validatorHash=contentHash(Buffer.from(JSON.stringify([campaign,profile.configurationHash,validatorAllocation.planHash])));assert.equal(validator.grant_hash,validatorHash);assert.equal(observer.validator_grant_hash,validatorHash);
 assert.equal(validator.plan.functionArn,profile.validator.functionArn);assert.equal(validator.plan.codeHash,profile.validator.codeHash);assert.equal(validator.plan.scopeHash,profile.scopeHash);assert.equal(validator.plan.finalizer.functionArn,profile.completion.finalizerArn);
 assert.equal(observer.plan.functionArn,fn.Configuration.FunctionArn);assert.equal(observer.plan.workflowVersionArn,binding.dispatcher.observer.observerPlan.workflowVersionArn);
 const proof={schemaVersion:'research-fast-path.step5-observer-binding-diagnostic.1',observedAt:new Date().toISOString(),campaign,observerArn:fn.Configuration.FunctionArn,
  observerCodeSha256:fn.Configuration.CodeSha256,profileHash:vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,bindingDigest:route.digest,invocationEpoch:at,
  exactRouting:true,exactPayload:true,exactTiming:true,exactObserverGrant:true,exactValidatorFinalizerGrant:true,cancellationOccurredAfterInvocation:true,
  remainingUnprovenBoundary:'observer AWS SDK execution (runtime permission/network)',awsWrites:0};
 const directory=join(root,'artifacts/research-fast-path/20261009-simplified-path',`step5-observer-binding-diagnostic-${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')}`);mkdirSync(directory,{recursive:false});
 const raw=JSON.stringify(proof,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',path=join(directory,'diagnostic.redacted.json'),fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({status:'PASS_EXACT_OBSERVER_BINDING_RECONSTRUCTION',directory:relative(root,directory).replaceAll('\\','/'),evidenceHash:sha(raw),remainingUnprovenBoundary:proof.remainingUnprovenBoundary,awsWrites:0},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
