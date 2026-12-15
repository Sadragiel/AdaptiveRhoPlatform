/** Read-only AWS preflight plus local immutable proposal for the omitted six-document
 * Step 5 runtime-IAM stage. Performs no AWS mutation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {planResearchFastPathRuntimeIamRenewal,researchFastPathRuntimeIamLogicalIds}
 from '../lib/research-fast-path-runtime-iam-renewal.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {parseScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1',awsProfile='adaptive-rho-deploy';
assert.match(account,/^[0-9]{12}$/);
const recoveryV5=process.env.RESEARCH_FAST_PATH_RECOVERY_V5==='1';
const campaign=recoveryV5?'v2-adaptive-e2e-20261011221453':'v2-adaptive-e2e-20261011185603',approvalId=recoveryV5?'RESEARCH-FAST-PATH-STEP5-UPSTREAM-RUNTIME-IAM-RECOVERY-20261011':'RESEARCH-FAST-PATH-STEP5-RUNTIME-IAM-AMENDMENT-AND-CONTINUE-20261011';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),out=join(base,recoveryV5?'step5-upstream-binding-runtime-iam-proposal-20261011':'step5-runtime-iam-amendment-proposal-20261011');
assert(!existsSync(out),'proposal directory already exists');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
function save(name:string,value:unknown){const bytes=Buffer.from(redact(value)),p=join(out,name),f=openSync(p,'wx',0o600);try{writeSync(f,bytes);fsyncSync(f);}finally{closeSync(f);}return sha(bytes);}
const parse=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',awsProfile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const template=(stack:string)=>{const body=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;return typeof body==='string'?JSON.parse(body):body;};
const policy=(t:any,id:string,name?:string)=>name?t.Resources[id].Properties.Policies.find((x:any)=>x.PolicyName===name).PolicyDocument:t.Resources[id].Properties.PolicyDocument;

function sourceInventory(){
 const paths=['infra/lib/research-fast-path-runtime-iam-renewal.ts','infra/lib/research-fast-path-runtime-iam.ts','infra/lib/research-fast-path-routing.ts','infra/lib/scientific-upstream-policies-v2.ts','infra/lib/scientific-run-cost-v2.ts','infra/lib/scientific-upstream-iam-release-review.ts','infra/test/research-fast-path-runtime-iam-renewal.test.ts','infra/test/scientific-technical-e2e-cost.test.ts','infra/scripts/prepare-research-fast-path-step5-runtime-iam-amendment.ts'];
 const files=Object.fromEntries(paths.map(path=>[path,sha(readFileSync(join(root,path)))]));return{files,hash:hash(files)};
}

async function main(){
 const caller=cli(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const stacks:any={};for(const name of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane']){const d=cli(['cloudformation','describe-stacks','--stack-name',name]).Stacks[0];assert.equal(d.StackStatus,'UPDATE_COMPLETE');stacks[name]={status:d.StackStatus,template:template(name)};}
 for(const desired of ['RUNNING','PENDING'])assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
 for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion','scientific-launch','scientific-observer','scientific-v2','experiment','control-smoke'])assert.deepEqual(cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 for(const pk of [`SCIENTIFIC_CAMPAIGN#${campaign}`,`ADMISSION#${campaign}`,`SCIENTIFIC_VALIDATOR_GRANT#${campaign}`,`SCIENTIFIC_OBSERVER_GRANT#${campaign}`,`SCIENTIFIC_LAUNCH_GRANT#${campaign}`,`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`]){
  const sk=pk.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE',row=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']);assert.equal(row.Item,undefined,`target identity exists: ${pk}`);
 }
 const budgets=cli(['budgets','describe-budgets','--account-id',account]).Budgets;
 for(const [name,limit] of [['AdaptiveRhoPlatform-Monthly-20USD',20],['adaptive-rho-dev-monthly-5usd',8]] as const){const b=budgets.find((x:any)=>x.BudgetName===name);assert(b&&Number(b.BudgetLimit.Amount)===limit&&Number(b.CalculatedSpend.ActualSpend.Amount)<limit,`budget mismatch: ${name}`);}
 const execution=stacks['AdaptiveRhoPlatform-dev-ExecutionPlane'].template,control=stacks['AdaptiveRhoPlatform-dev-ControlPlane'].template,
  vars=execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables,
  profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
 assert.equal(profile.campaignId,campaign);
 const launch=parse(join(base,recoveryV5?'step5-upstream-binding-materialization-20261011/launch-plan.redacted.json':'step5-campaign-materialization-20261011/launch-plan.redacted.json')),
  material=parse(join(base,recoveryV5?'step5-upstream-binding-materialization-20261011/completion.json':'step5-campaign-materialization-20261011/completion.json'));
 assert.equal(profile.plan.key,material.launchPlan.key);assert.equal(profile.plan.version,material.launchPlan.versionId);assert.equal(profile.plan.sha256,material.launchPlan.sha256);assert.equal(profile.plan.bytes,material.launchPlan.bytes);
 assert.equal(sha(Buffer.from(JSON.stringify(launch))),profile.plan.sha256);assert.equal(Buffer.byteLength(JSON.stringify(launch)),profile.plan.bytes);
 const old=parse(join(root,'artifacts/pre-pilot/technical-e2e-post-register-recovery-proposal-ae7d163a-3354-4c4a-8864-fe831a8bb106/packet.json')),
  versions=recoveryV5?(()=>{const run=join(base,'step5-upstream-binding-six-stage-execution-20261011'),hostDir=existsSync(join(run,'registered-hosts-artifact-read-recovery/completion.json'))?'registered-hosts-artifact-read-recovery':'registered-hosts',hosts=parse(join(run,hostDir,'completion.json')).qualifiedVersions,workflows=parse(join(run,'remaining-workflows/completion.json')).qualifiedVersions;return{controller:hosts.controller,observer:hosts.observer,dispatcher:hosts.dispatcher,observerWorkflow:workflows.observer,launchWorkflow:workflows.launch};})():{controller:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:7`,observer:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-observer:6`,dispatcher:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:8`,observerWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-observer:6`,launchWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-launch:7`},
  now=Math.floor(Date.now()/1000),window={now,deadline:now+57600,rateExpiry:now+61200,rateId:recoveryV5?'aws-public-technical-e2e-20261011-upstream-repair':'aws-public-technical-e2e-20261011-rounded-upper'},
  routing=planResearchFastPathRouting(old.routingRenewal.profile,old.routingRenewal.after,profile,versions,window),
  alternate=planResearchFastPathRouting(old.routingRenewal.profile,old.routingRenewal.after,profile,versions,{...window,deadline:window.deadline-3600,rateExpiry:window.rateExpiry-3600}),
  expected=scientificUpstreamPoliciesV2(profile,routing.binding,launch),alternateExpected=scientificUpstreamPoliciesV2(profile,alternate.binding,launch);
 assert.deepEqual({controllerParts:expected.controllerParts,dispatcher:expected.dispatcher,observer:expected.observer,launchWorkflow:expected.launchWorkflow,observerWorkflow:expected.observerWorkflow},
  {controllerParts:alternateExpected.controllerParts,dispatcher:alternateExpected.dispatcher,observer:alternateExpected.observer,launchWorkflow:alternateExpected.launchWorkflow,observerWorkflow:alternateExpected.observerWorkflow},'runtime IAM unexpectedly depends on service window');
 const projection=planResearchFastPathRuntimeIamRenewal({template:execution,expectedTemplateHash:hash(execution),profile,binding:routing.binding,launchPlan:launch});
 const names:Record<string,string|undefined>={ScientificV2DispatcherRole:'ScopedScientificObservation',ScientificV2ObserverRole:'ScopedScientificObservation',ScientificV2ObserverWorkflowRole:'InvokePinnedObserver',ScientificV2LaunchWorkflowRole:'BoundedScientificLaunch',ScientificV2ControllerPolicyA:undefined,ScientificV2ControllerPolicyB:undefined},changes=Object.fromEntries(researchFastPathRuntimeIamLogicalIds.map(id=>[id,{beforeHash:hash(policy(execution,id,names[id])),afterHash:hash(policy(projection.template,id,names[id]))}]));
 for(const arn of [profile.validator.functionArn,profile.completion.finalizerArn,versions.controller,versions.observer,versions.dispatcher]){const f=cli(['lambda','get-function','--function-name',arn]);assert.equal(f.Configuration?.FunctionArn,arn);assert.equal(f.Configuration?.State,'Active');}
 for(const arn of [profile.completion.companionVersionArn,versions.observerWorkflow,versions.launchWorkflow,`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-v2`]){const w=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(w.stateMachineArn,arn);assert.equal(w.status,'ACTIVE');}
 const inventory=sourceInventory(),evidence={schemaVersion:'research-fast-path.step5-runtime-iam-amendment-preflight.1',observedAt:now,callerArn:caller.Arn,account,region,campaign,stackHashes:{execution:hash(execution),control:hash(control)},targetIdentityAbsent:true,workloadIdle:true,budgets:budgets.map((b:any)=>({name:b.BudgetName,limit:b.BudgetLimit,actual:b.CalculatedSpend.ActualSpend})),profileHash:hash(profile),launchPlan:profile.plan,versions,staleCampaign:recoveryV5?'v2-adaptive-e2e-20261011185603':'v2-adaptive-acceptance-20260917',changes};
 mkdirSync(out,{recursive:false});
 const evidenceHash=save('preflight.redacted.json',evidence),projectionHash=save('projection.redacted.json',projection.template),inventoryArtifactHash=save('source-inventory.json',inventory);
 const packet={schemaVersion:'research-fast-path.step5-runtime-iam-amendment-packet.1',approvalId,campaign,baseApprovalId:recoveryV5?'RESEARCH-FAST-PATH-STEP5-UPSTREAM-BINDING-REPAIR-AND-E2E-20261011':'RESEARCH-FAST-PATH-STEP5-RUNTIME-IAM-REPAIR-AND-E2E-20261011-V2',basePacketHash:recoveryV5?'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd':'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be',validatorAmendmentPacketHash:recoveryV5?undefined:'sha256:2a0947a9dcac2fcaed775bd5b3a6478e3d14300b3557b28788ff371b5b67c3b5',preflightEvidenceHash:evidenceHash,sourceInventoryHash:inventory.hash,sourceInventoryArtifactHash:inventoryArtifactHash,baselineTemplateHash:projection.beforeTemplateHash,proposedTemplateHash:projection.afterTemplateHash,projectionArtifactHash:projectionHash,modified:[...researchFastPathRuntimeIamLogicalIds],policyChanges:changes,limits:{conditionalVersionedTemplatePutObject:1,createChangeSet:1,executeChangeSet:1,routingInsertRemaining:1,operatorMutationsRemaining:4,parentWorkflowStartsRemaining:1,automaticRetries:false},prohibitions:{otherIamChanges:true,newPolicies:true,fundingBeforeRepair:true,registrationBeforeRepair:true,manualLambdaInvocation:true,extraCampaigns:true}};
 const packetHash=save('packet.json',packet),manifest={schemaVersion:'research-fast-path.step5-runtime-iam-amendment-manifest.1',approvalId,campaign,packetHash,sourceInventoryHash:inventory.hash,preflightEvidenceHash:evidenceHash,baselineTemplateHash:projection.beforeTemplateHash,proposedTemplateHash:projection.afterTemplateHash,modified:packet.modified,limits:packet.limits,requiresExplicitApproval:true},manifestHash=save('manifest.json',manifest);
 console.log(JSON.stringify({status:'READY_FOR_RUNTIME_IAM_AMENDMENT_APPROVAL',directory:relative(root,out).replaceAll('\\','/'),approvalId,sourceInventoryHash:inventory.hash,sourceInventoryArtifactHash:inventoryArtifactHash,preflightEvidenceHash:evidenceHash,baselineTemplateHash:projection.beforeTemplateHash,proposedTemplateHash:projection.afterTemplateHash,manifestHash,packetHash},null,2));
}
main().catch((e:any)=>{console.error(String(e?.stderr?.toString()??e?.message??e).replaceAll(account,'<ACCOUNT_ID>').slice(0,8000));process.exitCode=1;});
