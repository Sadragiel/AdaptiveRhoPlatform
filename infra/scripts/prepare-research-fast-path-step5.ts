/** Materialize the approved simplified-path technical E2E after a fresh read-only
 * preflight. This script performs AWS reads and local append-only writes only. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,openSync,writeSync,fsyncSync,closeSync,readFileSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {assertResearchFastPathRuntimeIam} from '../lib/research-fast-path-runtime-iam.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';
assert.match(account,/^\d{12}$/);
const campaign='v2-adaptive-e2e-20261009125600';
const requestPath=join(root,'artifacts/research-fast-path/20261009-simplified-path/step4-complete-e2e-request-v3-20261011/request-b.json');
const requestHash='sha256:c4b4710917cb6f4a642fdd2652cde511a2cfa4cc2382ae7283c605a5f5ac53fb';
const readinessHash='sha256:9ebd16230a1cae66fdf35495e6bbd546188482c1f880ef77664387d4c5f95ba1';
const oldPacketPath=join(root,'artifacts/pre-pilot/technical-e2e-post-register-recovery-proposal-ae7d163a-3354-4c4a-8864-fe831a8bb106/packet.json');
const profilePath=join(root,'artifacts/research-fast-path/20261009-simplified-path/step4-active-registered-hosts-proposal-v3-20261010/profile.redacted.json');
const launchPath=join(root,'artifacts/research-fast-path/20261009-simplified-path/step4-launch-plan-20261010/launch-plan.redacted.json');
const sha=(b:Buffer|string)=>'sha256:'+createHash('sha256').update(b).digest('hex');
assert.equal(sha(readFileSync(requestPath)),requestHash,'approved request changed');
const parse=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};};
const select=(o:any,keys:string[])=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
const fnFields=['FunctionArn','Version','CodeSha256','Runtime','Role','Handler','Timeout','MemorySize','Environment','Architectures','PackageType','VpcConfig','EphemeralStorage'];
const wfFields=['stateMachineArn','definition','roleArn','type','loggingConfiguration','tracingConfiguration'];
const template=(stack:string)=>{const raw=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;
 return typeof raw==='string'?JSON.parse(raw):raw;};
const save=(path:string,value:unknown)=>{const fd=openSync(path,'wx',0o600),raw=JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
 try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}};

async function main(){
 const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const request=parse(requestPath),old=parse(oldPacketPath),profile=parse(profilePath),launch=parse(launchPath);
 assert.equal(request.campaign,campaign);assert.equal(profile.campaignId,campaign);assert.equal(launch.campaignId,campaign);
 const now=Math.floor(Date.now()/1000),deadline=now+57600,rateExpiry=deadline+3600;
 const rateId='aws-public-technical-e2e-20261011-rounded-upper';
 const versions={controller:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:6`,
  observer:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-observer:5`,
  dispatcher:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:7`,
  observerWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-observer:5`,
  launchWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-launch:6`};
 const routing=planResearchFastPathRouting(old.routingRenewal.profile,old.routingRenewal.after,profile,versions,{now,deadline,rateExpiry,rateId});
 const executionTemplate=template('AdaptiveRhoPlatform-dev-ExecutionPlane');
 assertResearchFastPathRuntimeIam(executionTemplate,scientificUpstreamPoliciesV2(profile,routing.binding,launch));
 const functionArns=[profile.validator.functionArn,profile.completion.finalizerArn,versions.controller,versions.observer,versions.dispatcher];
 const functions=functionArns.map((arn:string)=>{const f=cli(['lambda','get-function','--function-name',arn]).Configuration;
  assert.equal(f.FunctionArn,arn);assert.equal(f.State,'Active');return select(f,fnFields);});
 const workflowArns=[profile.completion.companionVersionArn,versions.observerWorkflow,versions.launchWorkflow,
  `arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-v2`];
 const workflows=workflowArns.map(arn=>{const w=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(w.status,'ACTIVE');return select(w,wfFields);});
 const templates={ExecutionPlane:contentHash(Buffer.from(JSON.stringify(executionTemplate))),ControlPlane:contentHash(Buffer.from(JSON.stringify(template('AdaptiveRhoPlatform-dev-ControlPlane'))))};
 assert.equal(templates.ExecutionPlane,'sha256:af21bf6cf390aa64d94a3ffc7f40834b9854e2eee24e94491c068f154c9dd1df');
 assert.equal(templates.ControlPlane,request.deployedBindings.controlPlaneTemplateSha256);
 const deployment={schema:'14B.operator-deployment.1',functions,templates,workflows};
 const base=structuredClone(old.operator.plan.budget);
 base.rates={...base.rates,id:rateId,validUntilEpochSeconds:rateExpiry};
 base.validator={...base.validator,functionArn:profile.validator.functionArn,codeHash:profile.validator.codeHash,scopeHash:profile.scopeHash,
  rateId,rateValidUntil:rateExpiry,finalizer:{...base.validator.finalizer,functionArn:profile.completion.finalizerArn}};
 base.launch={...base.launch,campaignId:campaign,configurationHash:profile.configurationHash,controllerArn:versions.controller,
  workflowArn:versions.launchWorkflow,plan:profile.plan,deadline,rateExpiry,rateId,otherServicesMicroUsd:419000,
  observerPlan:{...base.launch.observerPlan,rateId,rateValidUntil:rateExpiry,functionArn:versions.observer,workflowVersionArn:versions.observerWorkflow}};
 base.observerAvailableMicroUsd=160000;base.remainingServicesMicroUsd=559000;
 const provisional:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:campaign,budget:base,
  reviewedCostEvidenceHash:'sha256:'+'0'.repeat(64),reviewedDeploymentEvidenceHash:contentHash(Buffer.from(JSON.stringify(deployment)))};
 const cost=scientificRunCostV2(base,now);provisional.reviewedCostEvidenceHash=contentHash(Buffer.from(JSON.stringify(cost)));
 const reviewed=inspectScientificOperatorPlanV2(provisional,now);
 assert.equal(reviewed.budget.campaignReservedMicroUsd,request.budget.parentMaximumMicroUsd);
 assert.equal(reviewed.budget.campaignReservedMicroUsd+request.budget.adaptiveChildMaximumMicroUsd,
  request.budget.combinedInternalReservationMicroUsd);
 const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
 const directory=join(root,'artifacts/step14b',`research-fast-path-step5-${stamp}`);mkdirSync(directory,{recursive:false});
 const packet={schema:'14B.operator-packet.1',plan:provisional,planHash:reviewed.planHash,launch,cost,deployment};
 save(join(directory,'packet.redacted.json'),packet);save(join(directory,'routing.redacted.json'),routing);
 const authority={schemaVersion:'research-fast-path.step5-authority.1',requestHash,readinessHash,campaign,materializedAt:now,
  serviceWindow:{issuedAt:now,deadline,rateExpiry,windowSeconds:57600,minimumStartRemainingSeconds:28800,minimumBeforeEachWriteSeconds:1800},
  routingItemHash:contentHash(Buffer.from(JSON.stringify(routing.item))),operatorPlanHash:reviewed.planHash,
  limits:{routingWrites:1,operatorMutationCalls:4,workflowStarts:1,automaticRetries:false}};
 save(join(directory,'authority.json'),authority);
 console.log(JSON.stringify({status:'PASS_STEP5_MATERIALIZED',directory:relative(root,directory).replaceAll('\\','/'),...authority},null,2));
}
main().catch(error=>{console.error(error?.stderr?.toString()||error);process.exitCode=1;});
