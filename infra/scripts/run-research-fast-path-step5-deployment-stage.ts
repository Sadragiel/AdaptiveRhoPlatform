/** Durable six-stage Step 5 campaign rebind transport. One action per process. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {planActiveFinalizerAfterValidatorV2,planActiveFinalizerCompanionRenewalV2,
 planActiveRegisteredHostsAfterCompanionV2,planActiveRemainingScientificWorkflowsV2,
 assertValidatorRuntimeIamBindingV2,planActiveValidatorRenewalV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {assertActiveParentAdaptiveBindingsV2,assertActiveParentVerificationThrottleRetryV2,planActiveParentAdaptiveLaunchRenewalV2,planActiveParentCompletionRenewalV2,planActiveParentDispatcherRenewalV2,planActiveParentStaticSuffixRenewalV2} from '../lib/scientific-active-parent-rebind-v2.js';
import {reviewActiveParentRebindChangeSet,reviewActiveScientificRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';
import {reviewScientificUpstreamRelease} from '../lib/scientific-upstream-release-review.js';
import {planResearchFastPathRouting,type FastPathRoutingVersions} from '../lib/research-fast-path-routing.js';
import {assertResearchFastPathRuntimeIam} from '../lib/research-fast-path-runtime-iam.js';
import {assertRegisteredHostArtifactReadPolicy} from '../lib/research-fast-path-registered-host-artifact-read.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {parseScientificUpstreamProfileV2,type ScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {renewScientificWorkerIam,scientificWorkerIamLogicalIds} from '../lib/scientific-worker-iam-renewal.js';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {assertResearchFastPathTemplateQuota} from '../lib/research-fast-path-template-quota.js';
import {scientificCycleAccountBudgetMatches,scientificCycleAccountLimitMicroUsd,scientificCycleDevLimitMicroUsd} from '../lib/scientific-budget-evidence-v2.js';

const [stage,action,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const stages=['validator','finalizer','companion','registered-hosts','remaining-workflows','parent'];
assert(stages.includes(stage));assert(['publish','create','review','execute','verify'].includes(action));
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
const qualifiedPacketRelative=process.env.RESEARCH_FAST_PATH_QUALIFIED_PACKET??'';
assert(!qualifiedPacketRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(qualifiedPacketRelative),'qualified packet must be repository-relative');
const qualifiedPacket=qualifiedPacketRelative?parseResearchFastPathQualifiedPacket(JSON.parse(readFileSync(join(root,qualifiedPacketRelative),'utf8'))):undefined;
const recoveryV5=process.env.RESEARCH_FAST_PATH_RECOVERY_V5==='1';
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const workerIamRecovery=process.env.RESEARCH_FAST_PATH_WORKER_IAM_RECOVERY==='1';
const finalizerIamRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_IAM_RECOVERY==='1';
const finalizerRoleRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ROLE_IAM_RECOVERY==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const validatorIamRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_IAM_RECOVERY==='1';
const validatorBindingRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_BINDING_RECOVERY==='1';
const validatorRuntimeRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_RUNTIME_RECOVERY==='1';
const finalizerZipCodeRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ZIP_CODE_RECOVERY==='1';
const finalizerArtifactReadRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ARTIFACT_READ_RECOVERY==='1';
const launchPlanBindingRecovery=process.env.RESEARCH_FAST_PATH_LAUNCH_PLAN_BINDING_RECOVERY==='1';
const runtimeVersionIamRecovery=process.env.RESEARCH_FAST_PATH_RUNTIME_VERSION_IAM_RECOVERY==='1';
const parentWindowRebindRecovery=process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_RECOVERY==='1';
const parentStaticSuffixRepair=process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_REPAIR==='1';
const parentStaticSuffixAttempt=process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_ATTEMPT??'';
const unregisteredWindowRenewal=process.env.RESEARCH_FAST_PATH_UNREGISTERED_WINDOW_RENEWAL==='1';
const fundedWindowRecovery=process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_RECOVERY==='1';
const parentWindowInvocation=process.env.RESEARCH_FAST_PATH_WINDOW_INVOCATION??'';
if(parentWindowRebindRecovery){
 assert(qualifiedPacket);assert.equal(stage,'parent');assert.match(parentWindowInvocation,/^[a-z0-9][a-z0-9-]{0,63}$/);
 assert(!(unregisteredWindowRenewal&&fundedWindowRecovery),'window renewal cannot be both unregistered and funded');
 if(fundedWindowRecovery){
  assert.match(process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_MANIFEST_HASH??'',/^sha256:[a-f0-9]{64}$/,'exact funded-window manifest approval required');
  assert.match(process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_PACKET_HASH??'',/^sha256:[a-f0-9]{64}$/,'exact funded-window packet approval required');
 }else if(unregisteredWindowRenewal)assert.match(process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/,'exact unregistered window-renewal proposal approval required');
 else assert.equal(process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH,'sha256:0df2ae9ed5d03d03133a348360d9a540cbde63277418a40cc61854de7200f19e');
}
if(parentStaticSuffixRepair){assert(parentWindowRebindRecovery&&unregisteredWindowRenewal);assert.match(parentStaticSuffixAttempt,/^[a-z0-9][a-z0-9-]{0,63}$/);assert.match(process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/,'exact parent static-suffix repair proposal approval required');}
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';assert(proposalAttempt===''||/^[a-z0-9][a-z0-9-]{0,31}$/.test(proposalAttempt));
const resilientPilot=!!qualifiedPacket||process.env.RESEARCH_FAST_PATH_RESILIENT_PILOT==='1'||workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery;
assert([recoveryV5,recoveryV6,process.env.RESEARCH_FAST_PATH_RESILIENT_PILOT==='1',workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length<=1,'only one recovery path may be selected');
if(qualifiedPacket)assert.equal([recoveryV5,recoveryV6,process.env.RESEARCH_FAST_PATH_RESILIENT_PILOT==='1',workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length,0,'qualified packet cannot use a historical recovery mode');
const artifactReadRecovery=process.env.RESEARCH_FAST_PATH_ARTIFACT_READ_RECOVERY==='1';
const registeredHostsRollbackRecovery=process.env.RESEARCH_FAST_PATH_REGISTERED_HOSTS_ROLLBACK_RECOVERY==='1';
const observerRaceRegisteredHostsRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_REGISTERED_HOSTS_RECOVERY==='1';
if(registeredHostsRollbackRecovery){assert(recoveryV6);assert.equal(stage,'registered-hosts');assert.notEqual(action,'publish');}
if(observerRaceRegisteredHostsRecovery){assert(observerRaceRecovery);assert.equal(stage,'registered-hosts');assert.notEqual(action,'publish');}
const region='us-east-1',profile='adaptive-rho-deploy',campaign=qualifiedPacket?.context.campaignId??(validatorRuntimeRecovery?'v2-adaptive-e2e-20261106130000':validatorBindingRecovery?'v2-adaptive-e2e-20261106150000':validatorIamRecovery?'v2-adaptive-e2e-20261106090000':observerRaceRecovery?'v2-adaptive-e2e-20261105160000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105050000':finalizerIamRecovery?'v2-adaptive-e2e-20261105030000':workerIamRecovery?'v2-adaptive-e2e-20261105120000':resilientPilot?'v2-adaptive-e2e-20261103130000':recoveryV6?'v2-adaptive-e2e-20261012002000':recoveryV5?'v2-adaptive-e2e-20261011221453':'v2-adaptive-e2e-20261011185603'),oldCampaign=qualifiedPacket?.sourceReceipt.campaignId??(validatorRuntimeRecovery?'v2-adaptive-e2e-20261106150000':validatorBindingRecovery?'v2-adaptive-e2e-20261106090000':validatorIamRecovery?'v2-adaptive-e2e-20261105160000':observerRaceRecovery?'v2-adaptive-e2e-20261105050000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105030000':finalizerIamRecovery?'v2-adaptive-e2e-20261105120000':workerIamRecovery?'v2-adaptive-e2e-20261103130000':resilientPilot?'v2-adaptive-e2e-20261012002000':recoveryV6?'v2-adaptive-e2e-20261011221453':recoveryV5?'v2-adaptive-e2e-20261011185603':'v2-adaptive-e2e-20261009125600');
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),run=qualifiedPacket?join(base,`qualified-e2e-${campaign}`):join(base,validatorRuntimeRecovery?'step5-validator-runtime-six-stage-execution-20261106':validatorBindingRecovery?'step5-validator-binding-six-stage-execution-20261106':validatorIamRecovery?'step5-validator-iam-six-stage-execution-20261106':observerRaceRecovery?'step5-observer-race-six-stage-execution-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-six-stage-execution-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-six-stage-execution-20261105':workerIamRecovery?'step5-worker-iam-six-stage-execution-20261105':resilientPilot?'step5-resilient-pilot-six-stage-20261103':recoveryV6?'step5-log-options-six-stage-execution-20261012':recoveryV5?'step5-upstream-binding-six-stage-execution-20261011':'step5-six-stage-execution-20261011'),stageOut=join(run,stage),planRecoveryOut=join(run,stage==='registered-hosts'?'registered-hosts-plan-binding-recovery':stage==='remaining-workflows'?'remaining-workflows-plan-binding-recovery':'parent-plan-binding-recovery'),out=parentStaticSuffixRepair?join(run,`parent-static-suffix-repair-${parentStaticSuffixAttempt}`):parentWindowRebindRecovery?join(run,`parent-window-rebind-${parentWindowInvocation}`):runtimeVersionIamRecovery?join(run,'runtime-version-iam-recovery'):launchPlanBindingRecovery?planRecoveryOut:finalizerArtifactReadRecovery?join(run,'finalizer-artifact-read-recovery'):finalizerZipCodeRecovery?join(run,'finalizer-zip-code-recovery'):observerRaceRegisteredHostsRecovery?join(run,'registered-hosts-observer-race-recovery'):registeredHostsRollbackRecovery?join(run,'registered-hosts-rollback-recovery'):artifactReadRecovery?join(run,'registered-hosts-artifact-read-recovery'):stageOut;mkdirSync(out,{recursive:true});
if(artifactReadRecovery){assert(recoveryV5);assert.equal(stage,'registered-hosts');assert.notEqual(action,'publish');}
const stack=stage==='parent'?'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane';
const other=stage==='parent'?'AdaptiveRhoPlatform-dev-ExecutionPlane':'AdaptiveRhoPlatform-dev-ControlPlane';
const proposalDir=qualifiedPacket?resolve(root,qualifiedPacketRelative,'..'):join(base,(validatorRuntimeRecovery?'step5-validator-runtime-recovery-proposal-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-proposal-20261106':validatorIamRecovery?'step5-validator-iam-recovery-proposal-20261106':observerRaceRecovery?'step5-observer-race-recovery-proposal-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-proposal-20261105':'step5-finalizer-companion-iam-recovery-proposal-20261105')+(proposalAttempt?`-${proposalAttempt}`:''));
const recoveryPacket=(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?JSON.parse(readFileSync(join(proposalDir,'packet.json'),'utf8')):undefined;
const bucket=`cdk-hnb659fds-assets-${account}-${region}`,image=qualifiedPacket?.context.runtime.validatorImage.digest??(validatorRuntimeRecovery?recoveryPacket.validatorImage.imageDigest:resilientPilot?'sha256:dc29d47ba77cd5d422556f03482f9c32854434e8450ae9b431ba34feb4d6273f':'sha256:a28e1a1d5b5b48b895c16539be3e4f7d4def9d3fb8353cce1fb3ee01379edcbd'),scope=qualifiedPacket?.context.scopeHash??((observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?recoveryPacket.pilot.scopeHash:workerIamRecovery?'sha256:7bd84346d2c55a1b85a9da1ec70c87f554e8fc8066d9eb93cf1d22fcc98b1df5':resilientPilot?'sha256:76b1f3e0c4a54caed186b4b6794f0e050a7cc682007d085dd1e6bbe4e56d8f2f':recoveryV6?'sha256:47d52439d275c89b1c1ef9a5e571c9c793fd86ca22c4416021bf86a924e580f6':recoveryV5?'sha256:d65b45f31f51ca556cd49368b861695b9cc6f87f4a82735db46e373d30306673':'sha256:fbf0a197ee3c4b8c86d17957c04b3ff5400ac0ba5bed1067fce8f9ed578f41d9');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),hash=(v:unknown)=>sha(JSON.stringify(v));
if(fundedWindowRecovery){
 assert(parentWindowRebindRecovery,'funded-window authority is limited to parent rebind');
 const relative=process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_PROPOSAL??'';
 assert(relative&&!relative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(relative),'funded-window proposal must be repository-relative');
 const approved=join(root,relative);
 assert.equal(sha(readFileSync(join(approved,'manifest.json'))),process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_MANIFEST_HASH,'funded-window manifest approval mismatch');
 assert.equal(sha(readFileSync(join(approved,'packet.json'))),process.env.RESEARCH_FAST_PATH_FUNDED_WINDOW_PACKET_HASH,'funded-window packet approval mismatch');
}
if(launchPlanBindingRecovery){assert(qualifiedPacket);assert(['registered-hosts','remaining-workflows','parent'].includes(stage));const proposal=join(base,'local-qualification-20261109/launch-plan-binding-recovery-proposal-20261109');assert.equal(sha(readFileSync(join(proposal,'manifest.json'))),process.env.RESEARCH_FAST_PATH_APPROVED_LAUNCH_PLAN_RECOVERY_MANIFEST_HASH,'exact launch-plan recovery manifest approval required');assert.equal(sha(readFileSync(join(proposal,'packet.json'))),'sha256:b73a5a49e3e00ecfc0cf726f6c198989e0cc3db2cda8df28de11b51046403692','exact launch-plan recovery packet approval required');}
if(runtimeVersionIamRecovery){assert(qualifiedPacket);assert.equal(stage,'registered-hosts');const proposalName=process.env.RESEARCH_FAST_PATH_RUNTIME_VERSION_IAM_PROPOSAL??'';assert(/^[a-z0-9][a-z0-9-]{0,95}$/.test(proposalName),'exact runtime-version IAM proposal name required');const proposal=join(base,'local-qualification-20261109',proposalName);assert.equal(sha(readFileSync(join(proposal,'manifest.json'))),process.env.RESEARCH_FAST_PATH_APPROVED_RUNTIME_VERSION_IAM_MANIFEST_HASH,'exact runtime-version IAM recovery manifest approval required');assert.equal(sha(readFileSync(join(proposal,'packet.json'))),process.env.RESEARCH_FAST_PATH_APPROVED_RUNTIME_VERSION_IAM_PACKET_HASH,'exact runtime-version IAM recovery packet approval required');}
if(finalizerZipCodeRecovery){assert(qualifiedPacket);assert.equal(stage,'finalizer');const recovery=join(base,'local-qualification-20261108/finalizer-zip-code-recovery-proposal-20261108/manifest.json');assert.equal(sha(readFileSync(recovery)),process.env.RESEARCH_FAST_PATH_APPROVED_RECOVERY_MANIFEST_HASH,'exact finalizer ZIP recovery approval required');}
if(finalizerArtifactReadRecovery){assert(qualifiedPacket);assert.equal(stage,'finalizer');assert.notEqual(action,'publish');const recovery=join(base,'local-qualification-20261108/finalizer-artifact-read-recovery-proposal-20261108/manifest.json');assert.equal(sha(readFileSync(recovery)),process.env.RESEARCH_FAST_PATH_APPROVED_ARTIFACT_RECOVERY_MANIFEST_HASH,'exact finalizer artifact-read recovery approval required');}
const qualifiedJson=(reference:{path:string;sha256:string})=>{const body=readFileSync(join(root,reference.path));assert.equal(sha(body),reference.sha256,`qualified artifact changed: ${reference.path}`);return JSON.parse(body.toString('utf8'));};
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
function save(name:string,v:unknown){const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);const f=openSync(p,'wx',0o600);try{writeSync(f,redact(v));fsyncSync(f);}finally{closeSync(f);}}
const load=(dir:string,name:string)=>JSON.parse(readFileSync(join(dir,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const cli=(args:string[],env:NodeJS.ProcessEnv=process.env)=>{const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:action==='review'||action==='verify'?'2':'1'}}).trim();return raw?JSON.parse(raw):{};};
const op=(args:string[])=>cli([...args,'--profile',profile]);
function assumed(kind:'deploy-role'|'file-publishing-role'){
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name',`step5-${stage}`,'--duration-seconds','900']).Credentials;
 assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken&&c.Expiration);return{expiresAt:Date.parse(c.Expiration),env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};
}
function waitForStableStack(){let session=assumed('deploy-role');for(let poll=0;poll<160;poll++){
 if(Date.now()+120000>=session.expiresAt)session=assumed('deploy-role');
 const status=cli(['cloudformation','describe-stacks','--stack-name',stack],{...session.env,AWS_MAX_ATTEMPTS:'2'}).Stacks[0].StackStatus;
 if(status==='UPDATE_COMPLETE')return session;
 if((registeredHostsRollbackRecovery||observerRaceRegisteredHostsRecovery)&&status==='UPDATE_ROLLBACK_COMPLETE'&&poll<4){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);continue;}
 if(status.includes('ROLLBACK')||status.endsWith('_FAILED'))throw Error(`stack update failed: ${status}`);
 assert(['UPDATE_IN_PROGRESS','UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'].includes(status),`unexpected stack status: ${status}`);
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);
 }throw Error('stack update did not stabilize within 40 minutes');}
function template(name:string,env:NodeJS.ProcessEnv,changeSet?:string){const body=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;return typeof body==='string'?JSON.parse(body):body;}
function completion(name:string){const planRecovery=join(run,name==='registered-hosts'?'registered-hosts-plan-binding-recovery':name==='remaining-workflows'?'remaining-workflows-plan-binding-recovery':'parent-plan-binding-recovery'),finalizerArtifactRecovery=join(run,'finalizer-artifact-read-recovery'),observerRecovery=join(run,'registered-hosts-observer-race-recovery'),rollbackRecovery=join(run,'registered-hosts-rollback-recovery'),artifactRecovery=join(run,'registered-hosts-artifact-read-recovery');
 if(['registered-hosts','remaining-workflows','parent'].includes(name)&&existsSync(join(planRecovery,'completion.json')))return load(planRecovery,'completion.json');
 if(name==='finalizer'&&existsSync(join(finalizerArtifactRecovery,'completion.json')))return load(finalizerArtifactRecovery,'completion.json');
 if(name==='registered-hosts'&&existsSync(join(observerRecovery,'completion.json')))return load(observerRecovery,'completion.json');
 if(name==='registered-hosts'&&existsSync(join(rollbackRecovery,'completion.json')))return load(rollbackRecovery,'completion.json');
 return name==='registered-hosts'&&existsSync(join(artifactRecovery,'completion.json'))?load(artifactRecovery,'completion.json'):load(join(run,name),'completion.json');}
const adaptiveLaunchDirectory=()=>join(run,parentWindowRebindRecovery?`adaptive-launch-window-${parentWindowInvocation}`:'adaptive-launch');
const adaptiveLaunchCompletion=()=>load(adaptiveLaunchDirectory(),'completion.json');
function adaptiveCompletionArn(){
 const coreDirectory=parentWindowRebindRecovery?`adaptive-core-window-${parentWindowInvocation}`:
  existsSync(join(run,'adaptive-core-recovery','completion.json'))?'adaptive-core-recovery':'adaptive-core';
 const core=load(join(run,coreDirectory),'completion.json');
 const capsule=load(adaptiveLaunchDirectory(),'capsule.raw.json');
 const envelope=JSON.parse(capsule.envelope);
 assert.equal(envelope.profile.parentCampaign,campaign,'adaptive completion receipt is foreign');
 assert.equal(envelope.controllerWorkflowArn,core.controllerWorkflowArn,'adaptive completion receipt is from another controller');
 const arn=core.hosts.completion;
 assert.equal(core.plan.completionFunctionArn,arn,'adaptive core plan and readback disagree');
 assert.equal(envelope.completionFunctionArn,arn,'adaptive launch capsule disagrees with adaptive core completion');
 return arn as string;
}
function findArn(definition:any,kind:'observer'|'controller'){
 const matches=[...new Set((JSON.stringify(definition).match(new RegExp(`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*`,'g'))??[]))];assert.equal(matches.length,1);return matches[0];
}
function codeReceipt(before:any,kind:'controller'|'observer'|'dispatcher'){
 if(observerRaceRecovery){const c=load(join(base,'step5-observer-race-zip-publication-20261105'),'completion.json');return c.receipts[kind];}
 if(recoveryV6){const c=load(join(base,'step5-log-options-zip-publication-20261012'),'completion.json');return c.receipts[kind];}
 if(recoveryV5){const c=load(join(base,'step5-upstream-zip-publication-file-role-20261011'),'completion.json');return c.receipts[kind];}
 const id=`ScientificV2${kind[0].toUpperCase()+kind.slice(1)}Function`,code=before.Resources[id].Properties.Code;
 assert.equal(code.S3Bucket,bucket);const folder=kind==='dispatcher'?'launching-dispatcher':kind;
 const m=new RegExp(`^scientific-v2/${folder}/([a-f0-9]{64})\\.zip$`).exec(code.S3Key);assert(m&&code.S3ObjectVersion&&code.S3ObjectVersion!=='null');
 return{bucket,key:code.S3Key,versionId:code.S3ObjectVersion,sha256Base64:Buffer.from(m[1],'hex').toString('base64')};
}
const runtimeIamIds=['ScientificV2DispatcherRole','ScientificV2ObserverRole','ScientificV2ObserverWorkflowRole',
 'ScientificV2LaunchWorkflowRole','ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'];
function decode(value:any){if(value&&typeof value==='object')return value;assert.equal(typeof value,'string');try{return JSON.parse(value);}catch{return JSON.parse(decodeURIComponent(value));}}
function policy(t:any,id:string,name?:string){return name?t.Resources[id].Properties.Policies.find((x:any)=>x.PolicyName===name).PolicyDocument:t.Resources[id].Properties.PolicyDocument;}
function assertRegisteredHostArtifactReads(){
 if(!(recoveryV6||observerRaceRecovery)||stage!=='registered-hosts')return;
 const arn=`arn:aws:iam::${account}:policy/AdaptiveRhoAdaptiveUpstreamArtifactRead`;
 const metadata=op(['iam','get-policy','--policy-arn',arn]).Policy;
 const document=decode(op(['iam','get-policy-version','--policy-arn',arn,
   '--version-id',metadata.DefaultVersionId]).PolicyVersion.Document);
 if(observerRaceRegisteredHostsRecovery)assert.equal(hash(document),'sha256:1c23d81da5d1fb8251f66049e1a6c0dda8a10321fbefa0ddb10b82e7f8e3b6a6','artifact-read policy exact document mismatch');
 const receipts=load(join(base,observerRaceRecovery?'step5-observer-race-zip-publication-20261105':'step5-log-options-zip-publication-20261012'),'completion.json').receipts;
 assertRegisteredHostArtifactReadPolicy(document,receipts);
}
function predictRuntimeVersions():FastPathRoutingVersions{
 const lambda=(kind:string)=>{const listed=op(['lambda','list-versions-by-function','--function-name',`adaptive-rho-dev-scientific-${kind}`]).Versions,values=listed.filter((x:any)=>x.Version!=='$LATEST').map((x:any)=>Number(x.Version));assert(values.length);return`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-${kind}:${Math.max(...values)+1}`;};
 const workflow=(kind:string)=>{const arn=`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-${kind}`,listed=op(['stepfunctions','list-state-machine-versions','--state-machine-arn',arn]).stateMachineVersions,values=listed.map((x:any)=>Number(x.stateMachineVersionArn.split(':').at(-1)));assert(values.length);return`${arn}:${Math.max(...values)+1}`;};
 return{controller:lambda('controller'),observer:lambda('observer'),dispatcher:lambda('dispatcher'),observerWorkflow:workflow('observer'),launchWorkflow:workflow('launch')};
}
function runtimeVersions(){const path=join(out,'runtime-iam-versions.json');if(existsSync(path))return load(out,'runtime-iam-versions.json') as FastPathRoutingVersions;
 if(registeredHostsRollbackRecovery||observerRaceRegisteredHostsRecovery)return load(stageOut,'runtime-iam-versions.json') as FastPathRoutingVersions;
 assert.equal(stage,'registered-hosts');assert.equal(action,'publish');const versions=predictRuntimeVersions();save('runtime-iam-versions.json',versions);return versions;}
function applyRuntimeIam(p:any){
 if(!(recoveryV6||resilientPilot)||stage!=='registered-hosts')return p;
 if(qualifiedPacket){
  const matrix=qualifiedJson(qualifiedPacket.artifacts.iamMatrix),expected={dispatcher:matrix.dispatcher,observer:matrix.observer,observerWorkflow:matrix.observerWorkflow,launchWorkflow:matrix.launchWorkflow,controllerParts:[matrix.controllerA,matrix.controllerB]};
  let next=structuredClone(p.template);const replaceQualified=(id:string,name:string,document:any)=>{const matches=next.Resources[id].Properties.Policies.filter((x:any)=>x.PolicyName===name);assert.equal(matches.length,1);matches[0].PolicyDocument=structuredClone(document);};
  replaceQualified('ScientificV2DispatcherRole','ScopedScientificObservation',expected.dispatcher);replaceQualified('ScientificV2ObserverRole','ScopedScientificObservation',expected.observer);replaceQualified('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',expected.observerWorkflow);replaceQualified('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',expected.launchWorkflow);next.Resources.ScientificV2ControllerPolicyA.Properties.PolicyDocument=structuredClone(expected.controllerParts[0]);next.Resources.ScientificV2ControllerPolicyB.Properties.PolicyDocument=structuredClone(expected.controllerParts[1]);assertResearchFastPathRuntimeIam(next,expected);
  const workers=renewScientificWorkerIam(next,account,campaign,qualifiedPacket.context.configurationHash);next=workers.template;
  for(const [index,id] of scientificWorkerIamLogicalIds.entries()){
   const stageName=['generation','evaluation','training','selection','execution','reduction'][index];
   const actual=workers.documentByLogicalId[id],expected=matrix[`worker-${stageName}`];
   if(stageName!=='execution')assert.deepEqual(actual,expected,`worker IAM differs from qualified packet: ${id}`);
   else {
    // The qualified matrix binds the four common campaign statements.  The
    // execution role also has one independently reviewed DP statement which
    // renewScientificWorkerIam deliberately preserves and rebinds.  Comparing
    // the whole document to the common matrix incorrectly rejected that exact
    // preserved statement before any AWS write.
    assert.equal(actual?.Version,expected?.Version,`worker IAM version differs from qualified packet: ${id}`);
    assert.deepEqual(actual.Statement.slice(0,-1),expected.Statement,`worker IAM campaign statements differ from qualified packet: ${id}`);
    const dp=actual.Statement.at(-1);
    assert.equal(dp?.Sid,'ScientificCampaignPointsOnly','execution DP statement missing');
    assert.deepEqual(dp?.Action,['dynamodb:GetItem','dynamodb:PutItem'],'execution DP actions changed');
    assert.equal(dp?.Resource,`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-distinguished-points`,'execution DP resource changed');
    assert.deepEqual(dp?.Condition?.StringEquals,{'aws:RequestedRegion':'us-east-1'},'execution DP region changed');
    assert.deepEqual(dp?.Condition?.Null,{'dynamodb:LeadingKeys':'false'},'execution DP null guard changed');
    const keys=dp?.Condition?.['ForAllValues:StringLike']?.['dynamodb:LeadingKeys'];
    assert(Array.isArray(keys)&&keys.length===1&&keys[0]===`${campaign}|*|dp-shared-14A.1|6d7b466af25e52d419254740b9fa75e9983b02d9|1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a`,'execution DP binding changed');
   }
  }
  const candidates=[...runtimeIamIds,...workers.modifiedLogicalIds],modifiedRuntimeIamLogicalIds=candidates.filter(id=>!isDeepStrictEqual(p.template.Resources[id],next.Resources[id])),workerRuntimeIamLogicalIds=workers.modifiedLogicalIds.filter(id=>modifiedRuntimeIamLogicalIds.includes(id));
  return{...p,template:next,afterTemplateHash:hash(next),modifiedRuntimeIamLogicalIds,...(workerRuntimeIamLogicalIds.length?{workerRuntimeIamLogicalIds}:{}),workerRuntimeIamExpected:workers.documentByLogicalId,runtimeIamExpected:expected,runtimeIamVersions:runtimeVersions()};
 }
 const versions=runtimeVersions(),source=load(join(root,'artifacts/step14b/research-fast-path-step5-continuation-20261011T204742Z'),'routing.redacted.json'),launch=load(join(base,validatorRuntimeRecovery?'step5-validator-runtime-materialization-20261106':validatorBindingRecovery?'step5-validator-binding-materialization-20261106':validatorIamRecovery?'step5-validator-iam-materialization-20261106':observerRaceRecovery?'step5-observer-race-materialization-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-materialization-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-materialization-20261105':workerIamRecovery?'step5-worker-iam-materialization-20261105':resilientPilot?'step5-resilient-pilot-materialization-20261103':'step5-log-options-materialization-20261012'),'launch-plan.redacted.json'),vars=p.template.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables,profileValue=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH),now=Math.floor(Date.now()/1000),window={now,deadline:now+57600,rateExpiry:now+61200,rateId:validatorRuntimeRecovery?'aws-public-technical-e2e-20261106-validator-runtime':validatorBindingRecovery?'aws-public-technical-e2e-20261106-validator-binding':validatorIamRecovery?'aws-public-technical-e2e-20261106-validator-iam':observerRaceRecovery?'aws-public-technical-e2e-20261105-observer-race':finalizerRoleRecovery?'aws-public-technical-e2e-20261105-finalizer-role':finalizerIamRecovery?'aws-public-technical-e2e-20261105-finalizer-iam':workerIamRecovery?'aws-public-technical-e2e-20261105-worker-iam':resilientPilot?'aws-public-technical-e2e-20261103-pilot':'aws-public-technical-e2e-20261012-log-options'};
 const routing=planResearchFastPathRouting(source.profile,source.binding,profileValue,versions,window,resilientPilot),alternate=planResearchFastPathRouting(source.profile,source.binding,profileValue,versions,{...window,deadline:window.deadline-3600,rateExpiry:window.rateExpiry-3600},resilientPilot),expected=scientificUpstreamPoliciesV2(profileValue,routing.binding,launch);assert.deepEqual(expected,scientificUpstreamPoliciesV2(profileValue,alternate.binding,launch),'runtime IAM unexpectedly depends on service window');
 let next=structuredClone(p.template);const replace=(id:string,name:string,document:any)=>{const matches=next.Resources[id].Properties.Policies.filter((x:any)=>x.PolicyName===name);assert.equal(matches.length,1);matches[0].PolicyDocument=structuredClone(document);};
 replace('ScientificV2DispatcherRole','ScopedScientificObservation',expected.dispatcher);replace('ScientificV2ObserverRole','ScopedScientificObservation',expected.observer);replace('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',expected.observerWorkflow);replace('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',expected.launchWorkflow);next.Resources.ScientificV2ControllerPolicyA.Properties.PolicyDocument=structuredClone(expected.controllerParts[0]);next.Resources.ScientificV2ControllerPolicyB.Properties.PolicyDocument=structuredClone(expected.controllerParts[1]);assertResearchFastPathRuntimeIam(next,expected);
 const workers=renewScientificWorkerIam(next,account,campaign,profileValue.configurationHash);next=workers.template;
 return{...p,template:next,afterTemplateHash:hash(next),modifiedRuntimeIamLogicalIds:[...runtimeIamIds,...workers.modifiedLogicalIds],workerRuntimeIamLogicalIds:workers.modifiedLogicalIds,workerRuntimeIamExpected:workers.documentByLogicalId,runtimeIamExpected:expected,runtimeIamVersions:versions};
}
function projection(before:any){const beforeHash=hash(before),material=qualifiedPacket?{launchPlan:{key:qualifiedPacket.context.launchPlan.key,versionId:qualifiedPacket.context.launchPlan.versionId,sha256:qualifiedPacket.context.launchPlan.sha256,bytes:qualifiedPacket.context.launchPlan.bytes}}:load(join(base,validatorRuntimeRecovery?'step5-validator-runtime-materialization-20261106':validatorBindingRecovery?'step5-validator-binding-materialization-20261106':validatorIamRecovery?'step5-validator-iam-materialization-20261106':observerRaceRecovery?'step5-observer-race-materialization-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-materialization-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-materialization-20261105':workerIamRecovery?'step5-worker-iam-materialization-20261105':resilientPilot?'step5-resilient-pilot-materialization-20261103':recoveryV6?'step5-log-options-materialization-20261012':recoveryV5?'step5-upstream-binding-materialization-20261011':'step5-campaign-materialization-20261011'),'completion.json'),targetConfiguration=qualifiedPacket?.context.configurationHash??((observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?recoveryPacket.pilot.configurationHash:workerIamRecovery?'sha256:848fd3a876a7e7f17a9da4e6261c106df52c5c1f1e9d9ac0576dbe376da96c2d':resilientPilot?'sha256:486ccad93379bb1b3d733745e53a9b2c20e1b646819e28572007cc605287cca7':undefined);
 if(stage==='validator'){
  const launchPlan=qualifiedPacket?qualifiedJson(qualifiedPacket.artifacts.launchPlan):load(join(base,validatorRuntimeRecovery?'step5-validator-runtime-materialization-20261106':validatorBindingRecovery?'step5-validator-binding-materialization-20261106':validatorIamRecovery?'step5-validator-iam-materialization-20261106':observerRaceRecovery?'step5-observer-race-materialization-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-materialization-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-materialization-20261105':workerIamRecovery?'step5-worker-iam-materialization-20261105':resilientPilot?'step5-resilient-pilot-materialization-20261103':recoveryV6?'step5-log-options-materialization-20261012':recoveryV5?'step5-upstream-binding-materialization-20261011':'step5-campaign-materialization-20261011'),'launch-plan.redacted.json');
  assert.equal(launchPlan.campaignId,campaign,'validator launch-plan campaign mismatch');
  assert.equal(launchPlan.configurationHash,targetConfiguration,'validator launch-plan configuration mismatch');
  const planned=planActiveValidatorRenewalV2(before,beforeHash,oldCampaign,campaign,scope,image,
   recoveryV5||recoveryV6||workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery,
   targetConfiguration);
  assertValidatorRuntimeIamBindingV2(planned.validatorRuntimeIamExpected,account,campaign,targetConfiguration);
  return planned;
 }
 if(stage==='finalizer'){const v=completion('validator'),planned=planActiveFinalizerAfterValidatorV2(before,beforeHash,oldCampaign,campaign,scope,image,v.qualifiedVersionArn,v.addedVersionLogicalId,resilientPilot?targetConfiguration:undefined,observerRaceRecovery?{campaignId:'v2-adaptive-e2e-20261105050000',configurationHash:'sha256:bbc4ad35a56edf4174b314a61b85204634634158cc0a72f0b6485806ef8c0dd8',validatorArn:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-validator:12`}:finalizerRoleRecovery?{campaignId:'v2-adaptive-acceptance-20260917',configurationHash:'sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e',validatorArn:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-validator:4`}:undefined);
  if(!qualifiedPacket)return planned;
  const receipt=load(join(run,'finalizer-zip'),'publish-ack.json'),reference=qualifiedPacket.artifacts.finalizerZip;
  assert.equal(receipt.sha256,reference.sha256,'finalizer ZIP receipt hash mismatch');assert.equal(receipt.key,`scientific-v2/finalizer/${reference.sha256.slice(7)}.zip`);assert.match(receipt.versionId,/^[A-Za-z0-9._-]+$/);
  const next=structuredClone(planned.template);next.Resources.ScientificV2FinalizerFunction.Properties.Code={S3Bucket:bucket,S3Key:receipt.key,S3ObjectVersion:receipt.versionId};
  next.Resources[planned.addedVersionLogicalId].Properties.CodeSha256=Buffer.from(reference.sha256.slice(7),'hex').toString('base64');
  return{...planned,template:next,afterTemplateHash:hash(next),finalizerZipReceipt:{key:receipt.key,versionId:receipt.versionId,sha256:receipt.sha256}};
 }
 if(stage==='companion'){const f=completion('finalizer');return planActiveFinalizerCompanionRenewalV2(before,beforeHash,oldCampaign,campaign,resilientPilot?targetConfiguration:'sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e',f.qualifiedVersionArn,f.addedVersionLogicalId,resilientPilot,(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery)?{campaignId:observerRaceRecovery?'v2-adaptive-e2e-20261105050000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105030000':'v2-adaptive-acceptance-20260917',functionArn:observerRaceRecovery?`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-finalizer:13`:finalizerRoleRecovery?`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-finalizer:12`:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-finalizer:5`}:undefined);}
 if(stage==='registered-hosts'){
   if(runtimeVersionIamRecovery){
    const hosts=completion('registered-hosts'),workflows=completion('remaining-workflows'),versions={controller:hosts.qualifiedVersions.controller,observer:hosts.qualifiedVersions.observer,dispatcher:hosts.qualifiedVersions.dispatcher,observerWorkflow:workflows.qualifiedVersions.observer,launchWorkflow:workflows.qualifiedVersions.launch};
    const vars=before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables,profileValue=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH),source=load(join(root,'artifacts/step14b/research-fast-path-step5-continuation-20261011T204742Z'),'routing.redacted.json'),launch=qualifiedJson(qualifiedPacket!.artifacts.launchPlan),now=Math.floor(Date.now()/1000),window={now,deadline:now+57600,rateExpiry:now+61200,rateId:'aws-public-technical-e2e-20261108-finalizer-transport'};
    const routing=planResearchFastPathRouting(source.profile,source.binding,profileValue,versions,window,true),alternate=planResearchFastPathRouting(source.profile,source.binding,profileValue,versions,{...window,deadline:window.deadline-3600,rateExpiry:window.rateExpiry-3600},true),expected=scientificUpstreamPoliciesV2(profileValue,routing.binding,launch);assert.deepEqual(expected,scientificUpstreamPoliciesV2(profileValue,alternate.binding,launch),'runtime IAM unexpectedly depends on service window');
    let next=structuredClone(before);const replace=(id:string,name:string,document:any)=>{const matches=next.Resources[id].Properties.Policies.filter((x:any)=>x.PolicyName===name);assert.equal(matches.length,1);matches[0].PolicyDocument=structuredClone(document);};
    replace('ScientificV2DispatcherRole','ScopedScientificObservation',expected.dispatcher);replace('ScientificV2ObserverWorkflowRole','InvokePinnedObserver',expected.observerWorkflow);replace('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch',expected.launchWorkflow);assertResearchFastPathRuntimeIam(next,expected);
    const modifiedRuntimeIamLogicalIds=['ScientificV2DispatcherRole','ScientificV2ObserverWorkflowRole','ScientificV2LaunchWorkflowRole'];for(const id of modifiedRuntimeIamLogicalIds)assert(!isDeepStrictEqual(before.Resources[id],next.Resources[id]));
    return{beforeTemplateHash:beforeHash,template:next,afterTemplateHash:hash(next),addedVersionLogicalIds:{},modifiedRuntimeIamLogicalIds,runtimeIamExpected:expected};
   }
  const v=completion('validator'),f=completion('finalizer'),c=completion('companion');
  const vars=before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables;
  const old=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
  const plan=material.launchPlan;
  const next:ScientificUpstreamProfileV2={...old,campaignId:campaign,
   configurationHash:resilientPilot?targetConfiguration:old.configurationHash,
   scopeHash:scope,validator:{functionArn:v.qualifiedVersionArn,codeHash:image},completion:{finalizerArn:f.qualifiedVersionArn,companionVersionArn:c.qualifiedVersionArn},plan:{key:plan.key,version:plan.versionId,sha256:plan.sha256,bytes:plan.bytes}};
  return applyRuntimeIam(planActiveRegisteredHostsAfterCompanionV2(before,beforeHash,launchPlanBindingRecovery?old.campaignId:oldCampaign,next,{controller:codeReceipt(before,'controller'),observer:codeReceipt(before,'observer'),dispatcher:codeReceipt(before,'dispatcher')},observerRaceRecovery||recoveryV5||recoveryV6?'all':true,launchPlanBindingRecovery?false:resilientPilot,launchPlanBindingRecovery));
 }
 if(stage==='remaining-workflows'){
  const h=completion('registered-hosts'),oldArns={observer:findArn(before.Resources.ScientificV2ObserverWorkflow.Properties.Definition,'observer'),controller:findArn(before.Resources.ScientificV2LaunchWorkflow.Properties.Definition,'controller')};
  return planActiveRemainingScientificWorkflowsV2(before,beforeHash,oldCampaign,campaign,oldArns,{observer:h.qualifiedVersions.observer,controller:h.qualifiedVersions.controller},{observer:h.addedVersionLogicalIds.observer,controller:h.addedVersionLogicalIds.controller});
 }
 const h=completion('registered-hosts'),parent=before.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'][1];
 const old=[...new Set((JSON.stringify(parent).match(new RegExp(`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*`,'g'))??[]))];assert.equal(old.length,1);
 const currentLaunch=[...new Set((JSON.stringify(parent).match(new RegExp(`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*`,'g'))??[]))];
 let launchBinding:undefined|{oldArn:string;newArn:string};
 if(qualifiedPacket?.adaptive){
  assert.equal(currentLaunch.length,1,'qualified E2E parent adaptive-launch baseline is missing or ambiguous');
   const launchReceipt=adaptiveLaunchCompletion();
  assert.match(launchReceipt.launchArn??'',new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*$`));
  if(currentLaunch[0]!==launchReceipt.launchArn)launchBinding={oldArn:currentLaunch[0],newArn:launchReceipt.launchArn};
 }
  const planned=parentStaticSuffixRepair
   ?planActiveParentStaticSuffixRenewalV2(before,beforeHash,old[0],h.qualifiedVersions.dispatcher,currentLaunch[0],adaptiveLaunchCompletion().launchArn)
   :parentWindowRebindRecovery
   ?planActiveParentAdaptiveLaunchRenewalV2(before,beforeHash,currentLaunch[0],adaptiveLaunchCompletion().launchArn)
   :planActiveParentDispatcherRenewalV2(before,beforeHash,old[0],h.qualifiedVersions.dispatcher,launchBinding);
  if(qualifiedPacket){
   assert(planned.launchInitializationRetryAdded||planned.launchInitializationRetryAlreadyPresent,'qualified E2E parent must contain bounded launch initialization retry');
   if(qualifiedPacket.adaptive){
    const pins={dispatcher:h.qualifiedVersions.dispatcher,launch:adaptiveLaunchCompletion().launchArn,completion:adaptiveCompletionArn()};
    return {...planned,...planActiveParentCompletionRenewalV2(planned.template,planned.afterTemplateHash,pins)};
   }
  }
 return planned;
}
function fresh(allowTargetUpdate=false){
 const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const deploy=assumed('deploy-role'),current=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0],otherStack=cli(['cloudformation','describe-stacks','--stack-name',other],deploy.env).Stacks[0];
 if(allowTargetUpdate)assert(['UPDATE_IN_PROGRESS','UPDATE_COMPLETE'].includes(current.StackStatus),`unexpected target stack status: ${current.StackStatus}`);
 else if(artifactReadRecovery||registeredHostsRollbackRecovery||observerRaceRegisteredHostsRecovery||finalizerArtifactReadRecovery)assert.equal(current.StackStatus,'UPDATE_ROLLBACK_COMPLETE');
 else assert.equal(current.StackStatus,'UPDATE_COMPLETE');
 assert.equal(otherStack.StackStatus,'UPDATE_COMPLETE');
 for(const desired of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
 for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion','scientific-launch','scientific-observer','scientific-v2','experiment','control-smoke'])assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 const target=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${campaign}`},sk:{S:'STATE'}}),'--consistent-read']);
 if(parentWindowRebindRecovery&&unregisteredWindowRenewal){
  assert.equal(target.Item,undefined,'unregistered window parent rebind requires an absent campaign');
 }else if(parentWindowRebindRecovery){
  assert(target.Item,'funded-window parent rebind requires the exact existing campaign');
  const document=JSON.parse(target.Item.canonical.S);assert.equal(document.registration.campaignId,campaign);assert.equal(document.registration.configurationHash,qualifiedPacket!.context.configurationHash);
  assert.equal(document.state.cancelled,false);assert.deepEqual(document.state.attempts,[],'funded-window parent rebind refuses a started campaign');
 }else assert.equal(target.Item,undefined);
 const budgets=op(['budgets','describe-budgets','--account-id',account]).Budgets;
 const review=qualifiedPacket?.adaptive?.cycleCostReview;
 const cycle=review?qualifiedJson(review):undefined;
 const devLimit=scientificCycleDevLimitMicroUsd(cycle)/1_000_000,accountLimit=scientificCycleAccountLimitMicroUsd(cycle)/1_000_000;
 for(const [name,limit]of [['AdaptiveRhoPlatform-Monthly-20USD',accountLimit],['adaptive-rho-dev-monthly-5usd',devLimit]]as const){const b=budgets.find((x:any)=>x.BudgetName===name);assert(b&&(name==='AdaptiveRhoPlatform-Monthly-20USD'?scientificCycleAccountBudgetMatches(cycle,Number(b.BudgetLimit.Amount)):Number(b.BudgetLimit.Amount)===limit)&&Number(b.CalculatedSpend.ActualSpend.Amount)<limit);}
 assertRegisteredHostArtifactReads();
 if(stage==='validator'){const e=op(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageDigest=${image}`]);assert.equal(e.imageDetails?.[0]?.imageDigest,image);}
 return{deploy,current,before:template(stack,deploy.env),other:template(other,deploy.env)};
}
function views(p:any,env:NodeJS.ProcessEnv,name:string){
 cli(['cloudformation','wait','change-set-create-complete','--stack-name',stack,'--change-set-name',name],env);
 const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--no-include-property-values'],env),detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],env),proposed=template(stack,env,name);
 assert.equal(standard.Status,'CREATE_COMPLETE');assert.equal(standard.ExecutionStatus,'AVAILABLE');assert.equal(detailed.ChangeSetId,standard.ChangeSetId);assert.equal(hash(proposed),p.afterTemplateHash);return{standard,detailed,proposed};
}
function reviewRegisteredV6(before:any,p:any,standard:any,detailed:any,proposed:any){
 const effectiveRuntimeIam=p.workerRuntimeIamLogicalIds?[...runtimeIamIds,...scientificWorkerIamLogicalIds]:(p.modifiedRuntimeIamLogicalIds??runtimeIamIds),rawStandardIds=standard.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId),
  presentRuntimeIam=effectiveRuntimeIam.filter((id:string)=>rawStandardIds.includes(id));
 for(const id of effectiveRuntimeIam.filter((id:string)=>!presentRuntimeIam.includes(id)))
  assert.deepEqual(proposed.Resources[id],before.Resources[id],`omitted runtime IAM effect is not semantically unchanged: ${id}`);
 const added=Object.values(p.addedVersionLogicalIds) as string[],direct=[...added,'ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction',...presentRuntimeIam].sort(),
  taskPassives=scientificWorkerIamLogicalIds.map(id=>id.replace(/Role$/,'Task')).sort(),
  standardPassive=['ScientificV2LaunchWorkflow','ScientificV2LaunchWorkflowVersion','ScientificV2ObserverWorkflow','ScientificV2ObserverWorkflowVersion',...taskPassives].sort(),
  detailedPassive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].sort();
 const ids=(view:any)=>view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId).sort();
 const standardIds=ids(standard),requiredStandard=[...direct,...taskPassives].sort(),optionalStandard=standardPassive.filter(id=>!taskPassives.includes(id));
 for(const id of requiredStandard)assert(standardIds.includes(id),`missing required standard-view registered-host effect: ${id}`);
 assert(standardIds.every((id:string)=>requiredStandard.includes(id)||optionalStandard.includes(id)),
  'unexpected standard-view registered-host effects');
 assert.deepEqual(ids(detailed),[...direct,...detailedPassive].sort(),'unexpected detailed-view registered-host effects');
 const byId=(view:any,id:string)=>{const rows=view.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId===id);assert.equal(rows.length,1);return rows[0].ResourceChange;};
 const presentStandardPassive=standardPassive.filter(id=>standardIds.includes(id));
 for(const id of presentStandardPassive){assert.deepEqual(proposed.Resources[id],before.Resources[id],`passive registered-host resource changed: ${id}`);const r=byId(standard,id);assert.equal(r.Action,'Modify');assert.deepEqual(r.Scope,['Properties']);
  if(taskPassives.includes(id)){const role=id.replace(/Task$/,'Role');assert.equal(r.ResourceType,'AWS::ECS::TaskDefinition');assert.equal(r.Replacement,'Conditional');assert.equal(r.Details?.length,1);const d=r.Details[0];assert.equal(d.Target?.Name,'TaskRoleArn');assert.equal(d.Target?.RequiresRecreation,'Always');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${role}.Arn`);}
  else if(id.endsWith('Version')){const machine=id.replace(/Version$/,'');assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachineVersion');assert.equal(r.Replacement,'Conditional');assert.equal(r.Details?.length,1);const d=r.Details[0];assert.equal(d.Target?.Name,'StateMachineRevisionId');assert.equal(d.Target?.RequiresRecreation,'Always');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${machine}.StateMachineRevisionId`);}
  else{const role=id==='ScientificV2LaunchWorkflow'?'ScientificV2LaunchWorkflowRole':'ScientificV2ObserverWorkflowRole';assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Replacement,'False');assert.equal(r.Details?.length,1);const d=r.Details[0];assert.equal(d.Target?.Name,'RoleArn');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${role}.Arn`);}}
 for(const id of detailedPassive){assert.deepEqual(proposed.Resources[id],before.Resources[id],`detailed passive resource changed: ${id}`);const r=byId(detailed,id);assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details?.length,1);const d=r.Details[0];assert.equal(d.Target?.Name,'Definition');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);}
 const clean=(view:any,passive:string[],stripRole:boolean)=>{const copy=structuredClone(view);copy.Changes=copy.Changes.filter((x:any)=>!passive.includes(x.ResourceChange.LogicalResourceId));if(stripRole)for(const id of ['ScientificV2DispatcherFunction','ScientificV2ObserverFunction']){const r=byId(copy,id),role=r.Details.filter((d:any)=>d.Target?.Name==='Role');assert.equal(role.length,1);const d=role[0],roleId=id.replace('Function','Role');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${roleId}.Arn`);r.Details=r.Details.filter((x:any)=>x!==d);}return copy;};
 const effectiveProjection={...p,modifiedRuntimeIamLogicalIds:effectiveRuntimeIam,runtimeIamNoopLogicalIds:effectiveRuntimeIam.filter((id:string)=>!presentRuntimeIam.includes(id))};
 const reviewed=reviewActiveScientificRebindChangeSet(before,effectiveProjection,'active-registered-hosts',clean(standard,presentStandardPassive,true),clean(detailed,detailedPassive,false),proposed);
 return{...reviewed,orientationIndependentPassiveEffects:{standard:presentStandardPassive,detailed:detailedPassive}};
}
function reviewRuntimeVersionIam(before:any,p:any,standard:any,detailed:any,proposed:any){
 const modified=['ScientificV2DispatcherRole','ScientificV2ObserverWorkflowRole','ScientificV2LaunchWorkflowRole'].sort(),standardPassive=['ScientificV2DispatcherFunction','ScientificV2LaunchWorkflowVersion','ScientificV2LaunchWorkflow','ScientificV2ObserverWorkflowVersion','ScientificV2ObserverWorkflow'].sort(),detailedPassive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].sort();
 const ids=(view:any)=>view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId).sort(),byId=(view:any,id:string)=>{const rows=view.Changes.filter((x:any)=>x.ResourceChange.LogicalResourceId===id);assert.equal(rows.length,1);return rows[0].ResourceChange;};
 assert.deepEqual(ids(standard),[...modified,...standardPassive].sort(),'unexpected standard-view runtime-version IAM effects');assert.deepEqual(ids(detailed),[...modified,...detailedPassive].sort(),'unexpected detailed-view runtime-version IAM effects');
 for(const id of [...new Set([...standardPassive,...detailedPassive])])assert.deepEqual(proposed.Resources[id],before.Resources[id],`passive runtime-version IAM resource changed: ${id}`);
 for(const id of standardPassive){const r=byId(standard,id);assert.equal(r.Action,'Modify');assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details?.length,1);const d=r.Details[0];
  if(id==='ScientificV2DispatcherFunction'){assert.equal(r.ResourceType,'AWS::Lambda::Function');assert.equal(r.Replacement,'False');assert.equal(d.Target?.Name,'Role');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,'ScientificV2DispatcherRole.Arn');}
  else if(id.endsWith('Version')){const machine=id.replace(/Version$/,'');assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachineVersion');assert.equal(r.Replacement,'Conditional');assert.equal(d.Target?.Name,'StateMachineRevisionId');assert.equal(d.Target?.RequiresRecreation,'Always');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${machine}.StateMachineRevisionId`);}
  else{const role=id==='ScientificV2LaunchWorkflow'?'ScientificV2LaunchWorkflowRole':'ScientificV2ObserverWorkflowRole';assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Replacement,'False');assert.equal(d.Target?.Name,'RoleArn');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');assert.equal(d.CausingEntity,`${role}.Arn`);}}
 for(const id of detailedPassive){const r=byId(detailed,id);assert.equal(r.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(r.Action,'Modify');assert.equal(r.Replacement,'False');assert.deepEqual(r.Scope,['Properties']);assert.equal(r.Details?.length,1);const d=r.Details[0];assert.equal(d.Target?.Name,'Definition');assert.equal(d.Target?.RequiresRecreation,'Never');assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.CausingEntity,undefined);}
 const clean=(view:any,passive:string[])=>{const copy=structuredClone(view);copy.Changes=copy.Changes.filter((x:any)=>!passive.includes(x.ResourceChange.LogicalResourceId));return copy;};
 const reviewed=reviewScientificUpstreamRelease(before,{phase:'active-registered-hosts',template:p.template,added:[],modified,removed:[]},clean(standard,standardPassive),clean(detailed,detailedPassive),proposed);
 return{...reviewed,passiveDependencyEffects:{standard:standardPassive,detailed:detailedPassive}};
}
async function main(){
 if(qualifiedPacket){
  const expected=process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH;assert.match(expected??'',/^sha256:[a-f0-9]{64}$/,'exact qualified packet approval required');
  const actual=sha(readFileSync(join(root,qualifiedPacketRelative)));
  const materializationReceiptPath=join(base,`qualified-e2e-${campaign}`,'materialization','completion.json');
  if(actual===expected&&existsSync(materializationReceiptPath)){
   const receipt=JSON.parse(readFileSync(materializationReceiptPath,'utf8'));
   assert.notEqual(receipt.sourcePacketSha256,actual,'materialized deployments must use the derived packet with exact S3 VersionIds');
  }
  if(actual!==expected){const receipt=JSON.parse(readFileSync(join(base,`qualified-e2e-${campaign}`,'materialization','completion.json'),'utf8'));
   assert.equal(receipt.sourcePacketSha256,expected,'derived packet source approval mismatch');assert.equal(receipt.derivedPacket.sha256,actual,'derived packet receipt hash mismatch');
   assert.equal(receipt.derivedPacket.path.replaceAll('\\','/'),qualifiedPacketRelative.replaceAll('\\','/'),'derived packet receipt path mismatch');}
 }
 else if(observerRaceRegisteredHostsRecovery){
  assert.equal(sha(readFileSync(join(base,'step5-observer-race-registered-hosts-rollback-recovery-proposal-20261105/packet.json'))),
    'sha256:e2013ecc7208f8f35893f1af91d996ea7c15d61f9b580350009691ffadb3582b','exact observer-race recovery packet approval required');
 }
 else if(registeredHostsRollbackRecovery){const packetHash=sha(readFileSync(join(base,
   'step5-log-options-registered-hosts-rollback-recovery-proposal-20261012/packet.json')));
  assert.equal(packetHash,process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_SHA256,'exact recovery packet approval required');}
 else if(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery){const expected=process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH;assert.match(expected??'',/^sha256:[a-f0-9]{64}$/);
  assert.equal(sha(readFileSync(join(proposalDir,'packet.json'))),expected,'exact finalizer recovery packet approval required');}
 else if(workerIamRecovery)assert.equal(sha(readFileSync(join(base,'step5-worker-iam-recovery-proposal-attempt3-20261105/packet.json'))),'sha256:fdc820baefb1ad4f83a062e2b337ab879ba3732e2e9ead00e36ab272db7fca4f');
 else if(resilientPilot)assert.equal(sha(readFileSync(join(base,'step5-resilient-pilot-recovery-20261103/packet.json'))),'sha256:68a749891b35049501b54f6a2d6450b7b09e65cc47d3f4c1f7700b41a5e2ff1f');
 else if(recoveryV6)assert.equal(sha(readFileSync(join(base,'step5-log-options-recovery-proposal-v6-attempt2-20261012/packet.json'))),'sha256:dd7c707ab8b6f75deb40d44049de505837819298cbb303f87839e8be6e0e5ed1');
 else if(recoveryV5)assert.equal(sha(readFileSync(join(base,'step5-upstream-binding-recovery-proposal-v5-20261011/packet.json'))),'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd');
 else assert.equal(sha(readFileSync(join(base,'step5-runtime-iam-repair-proposal-v2-20261011/packet.json'))),'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be');
 const recoveryAdoption=artifactReadRecovery||registeredHostsRollbackRecovery||observerRaceRegisteredHostsRecovery||finalizerArtifactReadRecovery,adoptionSource=finalizerArtifactReadRecovery?join(run,'finalizer-zip-code-recovery'):stageOut;
 const f=fresh(action==='verify'),adoptCompletedCompanion=action==='verify'&&stage==='companion'&&!existsSync(join(out,'create-ack.json')),baseline=recoveryAdoption?load(adoptionSource,'baseline.json'):action==='verify'&&!adoptCompletedCompanion?load(out,'baseline.json'):f.before,p:any=projection(baseline),name=finalizerArtifactReadRecovery?`research-fast-path-step5-finalizer-artifact-recovery-${p.afterTemplateHash.slice(7,23)}`:(registeredHostsRollbackRecovery||observerRaceRegisteredHostsRecovery)?`research-fast-path-step5-registered-hosts-recovery-${p.afterTemplateHash.slice(7,23)}`:artifactReadRecovery?`research-fast-path-step5-hosts-recovery-${p.afterTemplateHash.slice(7,23)}`:`research-fast-path-step5-${stage}-${p.afterTemplateHash.slice(7,23)}`,key=p.afterTemplateHash.slice(7)+'.json';
 assertResearchFastPathTemplateQuota(p.template);
 if(p.alreadyComplete){
  assert.equal(stage,'companion');assert.equal(action,'verify');assert.equal(hash(f.before),p.afterTemplateHash);
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],f.deploy.env).StackResourceSummaries;
  const machineArn=resources.find((x:any)=>x.LogicalResourceId==='ScientificV2FinalizerCompanion')?.PhysicalResourceId;
  const versionArn=resources.find((x:any)=>x.LogicalResourceId==='ScientificV2FinalizerCompanionVersion')?.PhysicalResourceId;
  const roleName=resources.find((x:any)=>x.LogicalResourceId==='ScientificV2FinalizerCompanionRole')?.PhysicalResourceId;
  assert(machineArn&&versionArn&&roleName,'companion resource identity missing');
  const machine=op(['stepfunctions','describe-state-machine','--state-machine-arn',machineArn]);
  const version=op(['stepfunctions','describe-state-machine','--state-machine-arn',versionArn]);
  const expectedDefinition=f.before.Resources.ScientificV2FinalizerCompanion.Properties.Definition;
  assert.equal(machine.status,'ACTIVE');assert.equal(version.status,'ACTIVE');
  assert.deepEqual(JSON.parse(machine.definition),expectedDefinition);assert.deepEqual(JSON.parse(version.definition),expectedDefinition);
  assert.equal(version.description,f.before.Resources.ScientificV2FinalizerCompanionVersion.Properties.Description);
  const expectedPolicy=f.before.Resources.ScientificV2FinalizerCompanionRole.Properties.Policies[0];
  const actualPolicy=op(['iam','get-role-policy','--role-name',roleName,'--policy-name',expectedPolicy.PolicyName]);
  assert.deepEqual(decode(actualPolicy.PolicyDocument),expectedPolicy.PolicyDocument);
  save('completion-adoption.json',{stage,mode:'exact-no-write-adoption',templateHash:p.afterTemplateHash,machineArn,versionArn,roleName,definitionHash:hash(expectedDefinition),rolePolicyHash:hash(expectedPolicy.PolicyDocument),at:new Date().toISOString()});
  const result={stage,templateHash:p.afterTemplateHash,changeSetId:null,stackStatus:'UPDATE_COMPLETE',qualifiedVersionArn:versionArn,addedVersionLogicalId:'ScientificV2FinalizerCompanionVersion',noWriteAdoption:true,at:new Date().toISOString()};
  save('completion.json',result);console.log(JSON.stringify({action,status:'PASS_NO_WRITE_ADOPTION',...result}));return;
 }
 if(recoveryAdoption){assert.equal(hash(baseline),p.beforeTemplateHash);if(action!=='verify')assert.equal(hash(f.before),p.beforeTemplateHash,'live stack no longer matches the failed change-set baseline');}
 if(action==='publish'){
  const bytes=Buffer.from(JSON.stringify(p.template));assert.equal(sha(bytes),p.afterTemplateHash);
  if(existsSync(join(out,'publish-ack.json'))){assert(existsSync(join(out,'publish-intent.json')));const ack=load(out,'publish-ack.json');assert.equal(ack.key,key);assert.equal(ack.hash,p.afterTemplateHash);const pub=assumed('file-publishing-role'),s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});try{const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:ack.versionId,ExpectedBucketOwner:account}));assert(got.Body);const body=Buffer.from(await got.Body.transformToByteArray());assert.equal(sha(body),p.afterTemplateHash);assert.deepEqual(body,bytes);if(!existsSync(join(out,'publish-readback.json')))save('publish-readback.json',{key,versionId:ack.versionId,hash:p.afterTemplateHash,bytes:body.length,reconciled:true,at:new Date().toISOString()});}finally{s3.destroy();}console.log(JSON.stringify({stage,action,status:'PASS_RECONCILED',templateHash:p.afterTemplateHash,awsWrites:0}));return;}
  assert(!existsSync(join(out,'publish-intent.json')));save('baseline.json',f.before);save('projection.json',p.template);save('metadata.json',{stage,name,key,beforeTemplateHash:p.beforeTemplateHash,afterTemplateHash:p.afterTemplateHash,addedVersionLogicalId:p.addedVersionLogicalId,addedVersionLogicalIds:p.addedVersionLogicalIds});save('publish-intent.json',{stage,name,key,hash:p.afterTemplateHash,bytes:bytes.length,at:new Date().toISOString()});
  const pub=assumed('file-publishing-role'),s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});try{const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(p.afterTemplateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');save('publish-ack.json',{key,versionId:put.VersionId,hash:p.afterTemplateHash,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert(got.Body);const body=Buffer.from(await got.Body.transformToByteArray());assert.equal(sha(body),p.afterTemplateHash);assert.deepEqual(body,bytes);save('publish-readback.json',{key,versionId:put.VersionId,hash:p.afterTemplateHash,bytes:body.length,at:new Date().toISOString()});}finally{s3.destroy();}
  console.log(JSON.stringify({stage,action,status:'PASS',templateHash:p.afterTemplateHash,awsWrites:1}));return;
 }
 if(recoveryAdoption&&action==='create'){
  assert(!existsSync(join(out,'metadata.json')));const pub=load(adoptionSource,'publish-readback.json');assert.equal(pub.hash,p.afterTemplateHash);
   save('baseline.json',baseline);save('projection.json',p.template);save('metadata.json',{stage,name,key,beforeTemplateHash:p.beforeTemplateHash,afterTemplateHash:p.afterTemplateHash,addedVersionLogicalIds:p.addedVersionLogicalIds,recovery:observerRaceRegisteredHostsRecovery?'observer-race-artifact-read':registeredHostsRollbackRecovery?'registered-hosts-rollback':'artifact-read-permission'});
  save('publication-adoption.json',{source:join(adoptionSource,'publish-readback.json'),key:pub.key,versionId:pub.versionId,hash:pub.hash,adoptedAt:new Date().toISOString()});
 }
 const meta=load(out,'metadata.json');assert.equal(meta.name,name);assert.equal(meta.afterTemplateHash,p.afterTemplateHash);
 if(action==='create'){
   assert(!existsSync(join(out,'create-intent.json')));const pub=recoveryAdoption?load(adoptionSource,'publish-readback.json'):load(out,'publish-readback.json');assert.equal(pub.hash,p.afterTemplateHash);save('create-intent.json',{name,templateHash:p.afterTemplateHash,versionId:pub.versionId,at:new Date().toISOString()});
  const s=f.current,ack=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(pub.versionId)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],f.deploy.env);
  save('create-ack.json',{name,changeSetId:ack.Id,stackId:ack.StackId,templateHash:p.afterTemplateHash,at:new Date().toISOString()});console.log(JSON.stringify({stage,action,status:'PASS',awsWrites:1}));return;
 }
 const created=load(out,'create-ack.json');
 if(action==='verify'){
  assert(existsSync(join(out,'execute-intent.json')));const stable=waitForStableStack();const after=template(stack,stable.env);assert.equal(hash(after),p.afterTemplateHash);const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],stable.env).StackResourceSummaries;const result:any={stage,templateHash:p.afterTemplateHash,changeSetId:created.changeSetId,stackStatus:'UPDATE_COMPLETE',at:new Date().toISOString()};
  if(stage==='validator'||stage==='finalizer'){
   const logical=p.addedVersionLogicalId,arn=resources.find((x:any)=>x.LogicalResourceId===logical)?.PhysicalResourceId;assert.match(arn??'',new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`));const found=op(['lambda','get-function','--function-name',arn]);assert.equal(found.Configuration.State,'Active');result.qualifiedVersionArn=arn;result.addedVersionLogicalId=logical;if(stage==='validator'){
    assert.equal(found.Code.ResolvedImageUri,`${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${image}`);result.imageDigest=image;result.scopeHash=scope;
    const roleName=after.Resources.ScientificV2ValidatorRole.Properties.RoleName;
    const got=op(['iam','get-role-policy','--role-name',roleName,'--policy-name','ReadOnlyScientificValidation']);
    const document=decode(got.PolicyDocument);assert.deepEqual(document,p.validatorRuntimeIamExpected);
    result.validatorRuntimeIamDocumentHash=hash(document);
   }
  }else if(stage==='companion'){
   const arn=resources.find((x:any)=>x.LogicalResourceId==='ScientificV2FinalizerCompanionVersion')?.PhysicalResourceId;assert(arn);const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(found.status,'ACTIVE');result.qualifiedVersionArn=arn;
  }else if(stage==='registered-hosts'){
   result.qualifiedVersions={};result.addedVersionLogicalIds=p.addedVersionLogicalIds;for(const [kind,logical]of Object.entries(p.addedVersionLogicalIds)){const arn=resources.find((x:any)=>x.LogicalResourceId===logical)?.PhysicalResourceId;assert(arn);const found=op(['lambda','get-function','--function-name',arn]);assert.equal(found.Configuration.State,'Active');result.qualifiedVersions[kind]=arn;}
   if(recoveryV6||resilientPilot){
     const predicted=runtimeVersionIamRecovery?(()=>{const hosts=completion('registered-hosts'),workflows=completion('remaining-workflows');return{controller:hosts.qualifiedVersions.controller,observer:hosts.qualifiedVersions.observer,dispatcher:hosts.qualifiedVersions.dispatcher,observerWorkflow:workflows.qualifiedVersions.observer,launchWorkflow:workflows.qualifiedVersions.launch};})():runtimeVersions();
     if(runtimeVersionIamRecovery){
      for(const kind of ['controller','observer','dispatcher'] as const){const found=op(['lambda','get-function','--function-name',predicted[kind]]);assert.equal(found.Configuration.State,'Active');assert.equal(found.Configuration.FunctionArn,predicted[kind]);result.qualifiedVersions[kind]=found.Configuration.FunctionArn;}
      for(const arn of [predicted.observerWorkflow,predicted.launchWorkflow]){const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(found.status,'ACTIVE');assert.equal(found.stateMachineArn,arn);}
     }else for(const kind of ['controller','observer','dispatcher'] as const)
       assert.equal(result.qualifiedVersions[kind],predicted[kind],`unexpected ${kind} version`);
    const iam:any={};
    const names:Record<string,string>={
      ScientificV2DispatcherRole:'ScopedScientificObservation',
      ScientificV2ObserverRole:'ScopedScientificObservation',
      ScientificV2ObserverWorkflowRole:'InvokePinnedObserver',
      ScientificV2LaunchWorkflowRole:'BoundedScientificLaunch',
      ...Object.fromEntries(scientificWorkerIamLogicalIds.map(id=>[id,'ScientificCampaignStageOnly'])),
    };
    for(const id of (p.modifiedRuntimeIamLogicalIds??runtimeIamIds)){
     const resource=after.Resources[id];
     const physical=resources.find((x:any)=>x.LogicalResourceId===id)?.PhysicalResourceId;assert(physical);
     if(resource.Type==='AWS::IAM::Role'){
      const got=op(['iam','get-role-policy','--role-name',physical,'--policy-name',names[id]]);
      assert.deepEqual(decode(got.PolicyDocument),policy(after,id,names[id]));iam[id]=hash(decode(got.PolicyDocument));
     }else{
      const meta=op(['iam','get-policy','--policy-arn',physical]).Policy;
      const got=op(['iam','get-policy-version','--policy-arn',physical,'--version-id',meta.DefaultVersionId]).PolicyVersion;
      assert(got.IsDefaultVersion);assert.deepEqual(decode(got.Document),policy(after,id));iam[id]=hash(decode(got.Document));
     }
    }
    assertResearchFastPathRuntimeIam(after,p.runtimeIamExpected);result.runtimeIamDocumentHashes=iam;
    result.workerRuntimeIamDocumentHashes=Object.fromEntries(scientificWorkerIamLogicalIds.map(id=>[id,iam[id]]));
    result.predictedVersions=predicted;
   }
  }else if(stage==='remaining-workflows'){
   result.qualifiedVersions={};for(const [kind,logical]of [['observer','ScientificV2ObserverWorkflowVersion'],['launch','ScientificV2LaunchWorkflowVersion']]as const){const arn=resources.find((x:any)=>x.LogicalResourceId===logical)?.PhysicalResourceId;assert(arn);const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(found.status,'ACTIVE');result.qualifiedVersions[kind]=arn;}if(recoveryV6||resilientPilot){const predicted=launchPlanBindingRecovery?completion('registered-hosts').predictedVersions:load(join(run,'registered-hosts'),'runtime-iam-versions.json');assert.equal(result.qualifiedVersions.observer,predicted.observerWorkflow);assert.equal(result.qualifiedVersions.launch,predicted.launchWorkflow);}
  }else{const arn=resources.find((x:any)=>x.LogicalResourceId==='ScientificV2Workflow80641A01')?.PhysicalResourceId;assert(arn);const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(found.status,'ACTIVE');const definition=JSON.parse(found.definition),dispatcher=completion('registered-hosts').qualifiedVersions.dispatcher;assert.equal(JSON.stringify(definition).split(dispatcher).length-1,4);result.parentArn=arn;result.dispatcherArn=dispatcher;
    if(qualifiedPacket?.adaptive){
     const launch=adaptiveLaunchCompletion().launchArn,completion=adaptiveCompletionArn();
     const policy=after.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties;
     const live=op(['iam','get-role-policy','--role-name',found.roleArn.split('/').at(-1),'--policy-name',policy.PolicyName]);
     const pins={dispatcher,launch,completion};
     assertActiveParentAdaptiveBindingsV2(definition,policy.PolicyDocument,pins);
     assertActiveParentAdaptiveBindingsV2(definition,decode(live.PolicyDocument),pins);
     assertActiveParentVerificationThrottleRetryV2(definition);
     result.adaptiveLaunchArn=launch;
     result.adaptiveCompletionArn=completion;
    }
  }
  save('completion.json',result);console.log(JSON.stringify({stage,action,status:'PASS',...result}));return;
 }
 const v=views(p,f.deploy.env,name);assert.equal(v.standard.ChangeSetId,created.changeSetId);
 const phase:any=stage==='finalizer'?'active-finalizer-after-validator':stage==='registered-hosts'?'active-registered-hosts':stage==='remaining-workflows'?'active-remaining-workflows':`active-${stage}`;
  const reviewed=stage==='parent'?reviewActiveParentRebindChangeSet(f.before,p,v.standard,v.detailed,v.proposed):p.versionOnlyRecovery?reviewScientificUpstreamRelease(f.before,{phase:'active-companion',template:p.template,added:[],modified:[],removed:[],retainedVersionReplacements:p.retainedVersionReplacementLogicalIds},v.standard,v.detailed,v.proposed):runtimeVersionIamRecovery?reviewRuntimeVersionIam(f.before,p,v.standard,v.detailed,v.proposed):launchPlanBindingRecovery&&stage==='registered-hosts'?reviewScientificUpstreamRelease(f.before,{phase:'active-registered-hosts',template:p.template,added:Object.values(p.addedVersionLogicalIds),modified:[...p.modifiedFunctionLogicalIds,...p.modifiedRuntimeIamLogicalIds],removed:[]},v.standard,v.detailed,v.proposed):(recoveryV6||resilientPilot)&&stage==='registered-hosts'?reviewRegisteredV6(f.before,p,v.standard,v.detailed,v.proposed):reviewActiveScientificRebindChangeSet(f.before,p,phase,v.standard,v.detailed,v.proposed);
 const review={name,changeSetId:created.changeSetId,beforeTemplateHash:p.beforeTemplateHash,afterTemplateHash:p.afterTemplateHash,standardViewHash:hash(v.standard),detailedViewHash:hash(v.detailed),reviewed,at:new Date().toISOString()};
 if(action==='review'){save('review.json',review);console.log(JSON.stringify({stage,action,status:'PASS',reviewedEffectsHash:hash(reviewed),awsWrites:0}));return;}
 const prior=load(out,'review.json');for(const key of ['name','changeSetId','beforeTemplateHash','afterTemplateHash','standardViewHash','detailedViewHash'])assert.equal(review[key as keyof typeof review],prior[key]);
 if(action==='execute'){assert(!existsSync(join(out,'execute-intent.json')));save('execute-intent.json',{name,changeSetId:created.changeSetId,afterTemplateHash:p.afterTemplateHash,at:new Date().toISOString()});cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,'--client-request-token',name],f.deploy.env);save('execute-ack.json',{name,accepted:true,at:new Date().toISOString()});console.log(JSON.stringify({stage,action,status:'ACCEPTED',awsWrites:1}));return;}
 assert.fail('unreachable action');
}
main().catch((e:any)=>{console.error(redact({stage,action,status:'STOPPED',error:e?.stderr?.toString()??e?.message??String(e),stack:e?.stack}));process.exitCode=1;});
