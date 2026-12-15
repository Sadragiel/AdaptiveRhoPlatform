/** Durable per-campaign adaptive binding for qualified research-fast-path E2E.
 * One action per process; every mutation has an fsynced intent and exact
 * readback. No funding, workflow start or scientific routing is performed. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveControllerDeploymentDefinition} from '../lib/adaptive-controller-deployment.js';
import {inspectScientificCycleCostV2,scientificCycleAccountBudgetMatches,scientificCycleAccountLimitMicroUsd,scientificCycleDevLimitMicroUsd} from '../lib/scientific-budget-evidence-v2.js';
import {adaptiveLaunchDeploymentCapsule,adaptiveLaunchSelf} from '../lib/adaptive-launch-capsule.js';
import {adaptiveLaunchServiceVolume,type AdaptiveServiceReview} from '../lib/adaptive-launch-evidence.js';
import {adaptiveParentRegistrationIdentityHash,type AdaptiveLaunchEnvelope} from '../lib/adaptive-launch-coordinator.js';
import {estimateCampaignV2} from '../lib/scientific-campaign-v2.js';
import {researchFastPathQualifiedRateIdV2} from '../lib/research-fast-path-adaptive-parent-binding.js';
import {parseAdaptiveRegistryProfile} from '../lib/adaptive-registered-hosts.js';
import {adoptQualifiedAdaptiveWorkerRevision,applyActiveAdaptiveLaunchBinding,bindQualifiedAdaptiveWorkerEvidence,planActiveAdaptiveController,planActiveAdaptiveHosts,projectActiveAdaptiveCore,targetAdaptiveProfile,type QualifiedAdaptiveHosts} from '../lib/research-fast-path-adaptive-binding.js';
import {assertResearchFastPathTemplateQuota} from '../lib/research-fast-path-template-quota.js';
import {assertIndexedLambdaPlatform,assertLambdaImageManifest} from '../lib/research-fast-path-lambda-platform.js';
import {parseResearchFastPathQualifiedPacket,qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const [stage,action,packetRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
assert(['adaptive-core','adaptive-core-recovery','adaptive-launch','adaptive-core-window','adaptive-launch-window'].includes(stage));
const windowRecovery=stage.endsWith('-window'),coreStage=stage.startsWith('adaptive-core');
const initialWindowContractRecovery=process.env.RESEARCH_FAST_PATH_INITIAL_WINDOW_CONTRACT_RECOVERY==='1';
const unregisteredWindowRenewal=process.env.RESEARCH_FAST_PATH_UNREGISTERED_WINDOW_RENEWAL==='1';
const watchdogImageDeployment=process.env.RESEARCH_FAST_PATH_WATCHDOG_IMAGE_DEPLOYMENT==='1';
const repairedHostWindowRenewal=process.env.RESEARCH_FAST_PATH_REPAIRED_HOST_WINDOW_RENEWAL==='1';
const sourceWindowInvocation=process.env.RESEARCH_FAST_PATH_WINDOW_SOURCE_INVOCATION??'';
const windowInvocation=process.env.RESEARCH_FAST_PATH_WINDOW_INVOCATION??'';
const windowLeadSeconds=Number(process.env.RESEARCH_FAST_PATH_WINDOW_LEAD_SECONDS??0);
const initialWindowLeadSeconds=Number(process.env.RESEARCH_FAST_PATH_INITIAL_WINDOW_LEAD_SECONDS??(windowRecovery?0:1200));
assert(!windowInvocation||/^[a-z0-9][a-z0-9-]{0,63}$/.test(windowInvocation));
assert(!windowInvocation||windowRecovery,'window invocation is limited to window recovery stages');
assert(!initialWindowContractRecovery||windowRecovery,'initial window-contract recovery is limited to window stages');
assert(!unregisteredWindowRenewal||windowRecovery,'unregistered window renewal is limited to window stages');
assert(!unregisteredWindowRenewal||!!windowInvocation,'unregistered window renewal requires an invocation-specific journal');
assert(!watchdogImageDeployment||unregisteredWindowRenewal,'watchdog image deployment requires unregistered window renewal');
assert(!repairedHostWindowRenewal||unregisteredWindowRenewal,'repaired-host renewal requires unregistered window renewal');
assert(!(watchdogImageDeployment&&repairedHostWindowRenewal),'image deployment and repaired-host renewal are mutually exclusive');
if(repairedHostWindowRenewal)assert.match(sourceWindowInvocation,/^[a-z0-9][a-z0-9-]{0,63}$/,'repaired-host renewal requires an exact source invocation');
if(unregisteredWindowRenewal)assert.match(process.env.RESEARCH_FAST_PATH_WINDOW_RENEWAL_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/,'exact window-renewal proposal approval required');
assert(Number.isSafeInteger(windowLeadSeconds)&&windowLeadSeconds>=0&&windowLeadSeconds<=1800);
assert(!windowLeadSeconds||windowRecovery,'window lead is limited to window recovery stages');
assert(Number.isSafeInteger(initialWindowLeadSeconds)&&initialWindowLeadSeconds>=0&&initialWindowLeadSeconds<=1800);
assert(!initialWindowLeadSeconds||!windowRecovery,'initial window lead is limited to a fresh campaign binding');
if(!windowRecovery)assert.equal(initialWindowLeadSeconds,1200,'fresh qualified adaptive binding requires the approved 1200-second lead');
assert((coreStage?['publish','create','review','execute','verify']:['capsule','publish','create','review','execute','verify']).includes(action));
assert(packetRelative&&!packetRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(packetRelative));
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
const packetBytes=readFileSync(join(root,packetRelative)),materializedPacketHash=contentHash(packetBytes);
let packetHash=materializedPacketHash,packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8')));
assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3','adaptive binding requires target host evidence packet v3');assert(packet.adaptive&&packet.artifacts.adaptiveSourceCapsule);
const materializationReceipt=JSON.parse(readFileSync(join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'materialization','completion.json'),'utf8'));
assert.equal(materializationReceipt.derivedPacket.sha256,materializedPacketHash,'derived adaptive packet receipt mismatch');
const recoveryPacketRelative=process.env.RESEARCH_FAST_PATH_WATCHDOG_IMAGE_RECOVERY_PACKET??'';
if(recoveryPacketRelative){
 assert(!recoveryPacketRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(recoveryPacketRelative));
 const recoveryBytes=readFileSync(join(root,recoveryPacketRelative)),recoveryHash=contentHash(recoveryBytes);
 const capBindingRecovery=recoveryHash==='sha256:0eab8495839ea256ca27891ab371e159511e89b19e9d99b1230a089376976bb9';
 const orphanCapacityRecovery=capBindingRecovery&&process.env.RESEARCH_FAST_PATH_WINDOW_RENEWAL_PROPOSAL_HASH==='sha256:c02a2af5b6ef66b35070ec9a29adc9d1a42d4e84c0dfec04cc9900f8b27b793e';
 const diagnosticRecovery=recoveryHash==='sha256:dfd1342df8cb6bead953ad15195c43312a7e25eb7fa9407308e105b77014c418';
 const paginationRecovery=recoveryHash==='sha256:8122901478cdcf3128b3dccf9412287a7404208772000d4ef03719e319976ce9';
 const proposalRelative=orphanCapacityRecovery
  ?'artifacts/research-fast-path/watchdog-orphan-capacity-recovery-20261120-proposal/proposal.json'
  :capBindingRecovery
  ?'artifacts/research-fast-path/watchdog-cap-binding-recovery-20261120-proposal/proposal.json'
  :paginationRecovery
  ?'artifacts/research-fast-path/watchdog-scan-pagination-recovery-20261120-proposal/proposal.json'
  :diagnosticRecovery
  ?'artifacts/research-fast-path/watchdog-pre-registry-subphase-diagnostic-20261120-proposal/proposal.json'
  :'artifacts/research-fast-path/watchdog-container-image-recovery-20261120-proposal/proposal.json';
 const expectedProposalHash=orphanCapacityRecovery
  ?'sha256:c02a2af5b6ef66b35070ec9a29adc9d1a42d4e84c0dfec04cc9900f8b27b793e'
  :capBindingRecovery
  ?'sha256:91856e05328a0d29d133c455f54d0c4f4ac71747bccd46d005526c024544fb83'
  :paginationRecovery
  ?'sha256:9c91e37bb44a5d15903b30dc6cc0e64013350d9f07914d85d123cbec405e00d7'
  :diagnosticRecovery
  ?'sha256:c23439699763ef5e63e078511e5b5960f1cfe90778cdec5e1aa9be88eb87d4af'
  :'sha256:8a158ae6ea759a0bbdd63aecc92e57106a73ce6340d1bf5d38bfae361cfcf5e7';
 const expectedRecoveryHash=capBindingRecovery
  ?'sha256:0eab8495839ea256ca27891ab371e159511e89b19e9d99b1230a089376976bb9'
  :paginationRecovery
  ?'sha256:8122901478cdcf3128b3dccf9412287a7404208772000d4ef03719e319976ce9'
  :diagnosticRecovery
  ?'sha256:dfd1342df8cb6bead953ad15195c43312a7e25eb7fa9407308e105b77014c418'
  :'sha256:240527ee041f1f82a386276faedfbc38e529b8ade2d60c03c38975783bc43510';
 const proposalBytes=readFileSync(join(root,proposalRelative)),proposalHash=contentHash(proposalBytes);
 assert.equal(proposalHash,expectedProposalHash);assert.equal(process.env.RESEARCH_FAST_PATH_WINDOW_RENEWAL_PROPOSAL_HASH,proposalHash);
 const proposal=JSON.parse(proposalBytes.toString('utf8'));
 assert.equal(recoveryHash,expectedRecoveryHash);if(!orphanCapacityRecovery)assert.equal(recoveryHash,proposal.qualifiedPacketHash);else assert.equal(proposal.targetCampaign,packet.context.campaignId);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,recoveryHash);
 const sourceRelative='artifacts/research-fast-path/watchdog-phase-boundary-recovery-20261120-qualified-packet.json',sourceBytes=readFileSync(join(root,sourceRelative)),sourceHash=contentHash(sourceBytes);
 assert.equal(sourceHash,materializationReceipt.sourcePacketSha256);
 const source=parseResearchFastPathQualifiedPacket(JSON.parse(sourceBytes.toString('utf8'))),recovery=parseResearchFastPathQualifiedPacket(JSON.parse(recoveryBytes.toString('utf8')));
 if(diagnosticRecovery||paginationRecovery||capBindingRecovery){
  const predecessorRelative=capBindingRecovery
   ?'artifacts/research-fast-path/watchdog-scan-pagination-recovery-20261120-proposal/qualified-packet.json'
   :paginationRecovery
   ?'artifacts/research-fast-path/watchdog-pre-registry-subphase-diagnostic-20261120-proposal/qualified-packet.json'
   :'artifacts/research-fast-path/watchdog-container-image-recovery-20261120-proposal/qualified-packet.json',predecessorBytes=readFileSync(join(root,predecessorRelative)),predecessorHash=contentHash(predecessorBytes),predecessor=parseResearchFastPathQualifiedPacket(JSON.parse(predecessorBytes.toString('utf8')));
  if(capBindingRecovery)assert.equal(predecessorHash,'sha256:8122901478cdcf3128b3dccf9412287a7404208772000d4ef03719e319976ce9');
  else assert.equal(predecessorHash,proposal.sourcePacketHash);
  const normalizedDiagnostic=structuredClone(recovery);assert(normalizedDiagnostic.adaptive&&predecessor.adaptive);
  normalizedDiagnostic.adaptive.platformImageDigest=predecessor.adaptive.platformImageDigest;normalizedDiagnostic.adaptive.watchdogImageDigest=predecessor.adaptive.watchdogImageDigest;
  normalizedDiagnostic.adaptive.hostCodeHash=predecessor.adaptive.hostCodeHash;normalizedDiagnostic.adaptive.hostRuntimeManifestHash=predecessor.adaptive.hostRuntimeManifestHash;
  assert.deepEqual(normalizedDiagnostic,predecessor,'diagnostic watchdog packet changes unapproved fields');
 }
 else assert.equal(sourceHash,proposal.sourcePacketHash);
 const normalizedRecovery=structuredClone(recovery);assert(source.adaptive&&normalizedRecovery.adaptive&&packet.adaptive);
 normalizedRecovery.adaptive.platformImageDigest=source.adaptive.platformImageDigest;normalizedRecovery.adaptive.watchdogImageDigest=source.adaptive.watchdogImageDigest;
 normalizedRecovery.adaptive.hostCodeHash=source.adaptive.hostCodeHash;normalizedRecovery.adaptive.hostRuntimeManifestHash=source.adaptive.hostRuntimeManifestHash;
 assert.deepEqual(normalizedRecovery,source,'watchdog recovery packet changes unapproved fields');
 assert.deepEqual(packet.adaptive,source.adaptive,'materialized packet adaptive authority drifted from approved source');
 const effective=structuredClone(packet);effective.adaptive=structuredClone(recovery.adaptive);packet=parseResearchFastPathQualifiedPacket(effective);packetHash=recoveryHash;
}else assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,materializationReceipt.sourcePacketSha256,'exact source packet approval required');
assert.equal(packet.context.account,account);
if(initialWindowContractRecovery){
 assert.equal(packet.context.campaignId,'v2-adaptive-e2e-20261110223000');
 assert.equal(materializationReceipt.sourcePacketSha256,'sha256:0581d87aa0bc49835733c11b940294647790e6a99e02a05014cefdc45730ab83');
 assert.equal(process.env.RESEARCH_FAST_PATH_WINDOW_RECOVERY_PROPOSAL_HASH,'sha256:d9f8fbf6052bd8977c1afa68b1d440011eebd3b8252925c3bf7e4e6e9f58fb76');
}
const region='us-east-1',profile='adaptive-rho-deploy',stack='AdaptiveRhoPlatform-dev-ExecutionPlane',other='AdaptiveRhoPlatform-dev-ControlPlane';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`),stageDirectory=windowInvocation?`${stage}-${windowInvocation}`:stage,out=join(base,stageDirectory);mkdirSync(out,{recursive:true});
const sha=(v:Buffer|string)=>contentHash(typeof v==='string'?Buffer.from(v):v),hash=(v:unknown)=>{const encoded=JSON.stringify(v);return sha(encoded===undefined?'undefined':encoded);};
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);const fd=openSync(p,'wx',0o600);try{writeSync(fd,redact(v));fsyncSync(fd);}finally{closeSync(fd);}};
const saveRaw=(name:string,v:Buffer)=>{const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);const fd=openSync(p,'wx',0o600);try{writeSync(fd,v);fsyncSync(fd);}finally{closeSync(fd);}};
const load=(dir:string,name:string)=>JSON.parse(readFileSync(join(dir,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const artifact=(r:{path:string;sha256:string})=>{const b=readFileSync(join(root,r.path));assert.equal(sha(b),r.sha256);return b;};
const platformRecoveryRelative=process.env.RESEARCH_FAST_PATH_ADAPTIVE_PLATFORM_RECOVERY??'';
let platformRecoveryBaseline:string|undefined;
if(platformRecoveryRelative){
 assert(!recoveryPacketRelative&&!windowRecovery&&['adaptive-core-recovery','adaptive-launch'].includes(stage));
 assert(!platformRecoveryRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(platformRecoveryRelative));
 const raw=readFileSync(join(root,platformRecoveryRelative)),recovery=JSON.parse(raw.toString('utf8'));
 const recoveryHash=sha(raw);
 assert.equal(recoveryHash,process.env.RESEARCH_FAST_PATH_ADAPTIVE_PLATFORM_RECOVERY_SHA256);
 assert.equal(recovery.schemaVersion,'research-fast-path.lambda-platform-recovery.1');
 assert.equal(recovery.campaign,packet.context.campaignId);
 assert.equal(recovery.sourcePacketSha256,materializationReceipt.sourcePacketSha256);
 assert.equal(recovery.derivedPacketSha256,materializedPacketHash);
 const failed=load(join(base,'adaptive-core'),'metadata.json'),executed=load(join(base,'adaptive-core'),'execute-ack.json');
 assert.equal(executed.accepted,true);
 assert.equal(failed.afterTemplateHash,recovery.failedTemplateHash);
 const intent=load(join(base,'adaptive-core'),'execute-intent.json');
 assert.equal(executed.name,intent.name);
 assert.equal(intent.templateHash,failed.afterTemplateHash);
 assert.equal(intent.changeSetId,recovery.failedChangeSetId.replaceAll('<ACCOUNT_ID>',account));
 const rollback=JSON.parse(artifact(recovery.rollback).toString('utf8'));
 assert(rollback.events.some((event:any)=>event.status==='UPDATE_FAILED'&&
  typeof event.reason==='string'&&event.reason.includes('image manifest, config or layer media type')&&event.reason.includes(recovery.indexDigest)));
 const inspection=JSON.parse(artifact(recovery.inspection).toString('utf8'));
 const replay=JSON.parse(artifact(recovery.replay).toString('utf8'));
 assert.equal(inspection.stack,'UPDATE_ROLLBACK_COMPLETE');
 assert.equal(inspection.publishedPlatform,true);
 assert.equal(inspection.index.digest,recovery.indexDigest);
 assert.equal(inspection.platform.digest,recovery.platformDigest);
 assertIndexedLambdaPlatform(inspection.index.raw,inspection.platform.raw,recovery.indexDigest,recovery.platformDigest);
 assert.equal(replay.status,'PASS_LAMBDA_PLATFORM_REPLAY');
 assert.equal(replay.sameRootFsAndConfig,true);
 assert.equal(replay.indexDigest,recovery.indexDigest);
 assert.equal(replay.platformDigest,recovery.platformDigest);
 assert.equal(replay.hostCodeHash,packet.adaptive!.hostCodeHash);
 assert.equal(replay.hostRuntimeManifestHash,packet.adaptive!.hostRuntimeManifestHash);
 assert.equal(replay.replay.completedLocalWorkers,2);
 assert.equal(replay.replay.callbacks,1);
 assert.deepEqual(replay.replay.verifiedStages,['execution','reduction']);
 assert.equal(replay.replay.awsCalls,0);
 assert.equal(packet.adaptive!.platformImageDigest,recovery.indexDigest);
 assert.equal(packet.adaptive!.watchdogImageDigest,recovery.indexDigest);
 const corrected=structuredClone(packet);
 corrected.adaptive!.platformImageDigest=recovery.platformDigest;
 corrected.adaptive!.watchdogImageDigest=recovery.platformDigest;
 packet=parseResearchFastPathQualifiedPacket(corrected);
 packetHash=recoveryHash;platformRecoveryBaseline=failed.beforeTemplateHash;
}
const sourceCapsuleRaw=artifact(packet.artifacts.adaptiveSourceCapsule!).toString('utf8').trim(),sourceCapsule=JSON.parse(sourceCapsuleRaw),sourceEnvelope=JSON.parse(sourceCapsule.envelope);
assert.equal(sourceEnvelope.profile.parentCampaign,packet.adaptive!.sourceParentCampaign);assert.equal(sourceEnvelope.profile.adaptiveCampaign,packet.adaptive!.sourceAdaptiveCampaign);
const sourceProfile=parseAdaptiveRegistryProfile(JSON.stringify(sourceEnvelope.profile),hash(sourceEnvelope.profile));
const workerRenewal=packet.adaptive!.workerRenewal
 ?JSON.parse(artifact(packet.adaptive!.workerRenewal).toString('utf8').replaceAll('<ACCOUNT_ID>',account)):undefined;
const workerRevision=workerRenewal?adoptQualifiedAdaptiveWorkerRevision(sourceProfile,workerRenewal):sourceProfile;
const workerAssemblyEvidence=packet.adaptive!.workerAssemblyEvidence;
assert(windowRecovery||workerAssemblyEvidence,'fresh adaptive binding requires pinned worker inventory evidence');
const workerHashes=workerAssemblyEvidence
 ?bindQualifiedAdaptiveWorkerEvidence(workerRevision,JSON.parse(artifact(workerAssemblyEvidence).toString('utf8'))):undefined;
const workerAssemblySha256=workerHashes?.assemblyHash;
const runtimeSource=workerHashes?.profile??workerRevision;
const cycleCostReview=packet.adaptive!.cycleCostReview
 ?JSON.parse(artifact(packet.adaptive!.cycleCostReview).toString('utf8')):undefined;
const cli=(args:string[],env:NodeJS.ProcessEnv=process.env)=>{const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const op=(args:string[])=>cli([...args,'--profile',profile]);
function assumed(kind:'deploy-role'|'file-publishing-role'){
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name',`rfp-${stage}`,'--duration-seconds','900']).Credentials;
 assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);return{env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};
}
function template(name:string,env:NodeJS.ProcessEnv,changeSet?:string){const body=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;return typeof body==='string'?JSON.parse(body):body;}
function fresh(allowUpdate=false){const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const deploy=assumed('deploy-role'),current=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0],peer=cli(['cloudformation','describe-stacks','--stack-name',other],deploy.env).Stacks[0];
 const stable=stage==='adaptive-core-recovery'?['UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE']:['UPDATE_COMPLETE'];assert(allowUpdate?['UPDATE_IN_PROGRESS','UPDATE_COMPLETE'].includes(current.StackStatus):stable.includes(current.StackStatus));assert.equal(peer.StackStatus,'UPDATE_COMPLETE');
 for(const desired of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
 for(const name of ['scientific-v2','scientific-observer','scientific-launch','scientific-finalizer-companion','adaptive-controller'])assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${name}`,'--status-filter','RUNNING']).executions,[]);
 const target=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${packet.context.campaignId}`},sk:{S:'STATE'}}),'--consistent-read']);
 if(windowRecovery&&!initialWindowContractRecovery&&!unregisteredWindowRenewal){
  assert(target.Item,'funded-window recovery requires the exact existing campaign');
  const document=JSON.parse(target.Item.canonical.S);
  assert.equal(document.registration.campaignId,packet.context.campaignId);assert.equal(document.registration.configurationHash,packet.context.configurationHash);
  assert.equal(document.state.cancelled,false);assert.deepEqual(document.state.attempts,[],'funded-window recovery refuses a started campaign');
 }else assert.equal(target.Item,undefined,'target campaign already exists');
 const budgets=op(['budgets','describe-budgets','--account-id',account]).Budgets,dev=budgets.find((x:any)=>x.BudgetName==='adaptive-rho-dev-monthly-5usd'),acct=budgets.find((x:any)=>x.BudgetName==='AdaptiveRhoPlatform-Monthly-20USD');
 const devLimit=scientificCycleDevLimitMicroUsd(cycleCostReview)/1_000_000,accountLimit=scientificCycleAccountLimitMicroUsd(cycleCostReview)/1_000_000;
 assert.equal(Number(dev?.BudgetLimit?.Amount),devLimit);assert(Number(dev.CalculatedSpend.ActualSpend.Amount)+0.99944<=devLimit);assert(scientificCycleAccountBudgetMatches(cycleCostReview,Number(acct?.BudgetLimit?.Amount)));assert(Number(acct.CalculatedSpend.ActualSpend.Amount)+0.99944<=accountLimit);
 const before=template(stack,deploy.env);
 if(platformRecoveryBaseline&&stage==='adaptive-core-recovery'&&action!=='verify'){
  assert.equal(current.StackStatus,'UPDATE_ROLLBACK_COMPLETE');
  assert.equal(hash(before),platformRecoveryBaseline,'the rolled-back static suffix does not match the reviewed baseline');
 }
 if(workerRenewal||workerAssemblyEvidence){
  if(workerRenewal)assert.equal(hash(before.Resources.AdaptiveWorkerTask),workerRenewal.taskTemplateHash,'worker task template no longer matches the reviewed replacement');
  const runtime=runtimeSource.runtime,task=op(['ecs','describe-task-definition','--task-definition',runtime.taskDefinition]).taskDefinition;
  assert.equal(task.taskDefinitionArn,runtime.taskDefinition);assert.equal(task.status,'ACTIVE');
  assert.equal(task.taskRoleArn,runtime.taskRole);assert.equal(task.executionRoleArn,runtime.executionRole);
  assert.equal(task.containerDefinitions.length,1);assert.equal(task.containerDefinitions[0].name,'worker');
  assert.equal(task.containerDefinitions[0].image,`${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${runtime.imageDigest}`);
 }
 return{deploy,current,before,budgets};}
function stackPhysicalId(logicalId:string,env=assumed('deploy-role').env):string{
 const resource=cli(['cloudformation','describe-stack-resource','--stack-name',stack,'--logical-resource-id',logicalId],env).StackResourceDetail;
 assert.equal(resource.LogicalResourceId,logicalId);
 assert(typeof resource.PhysicalResourceId==='string'&&resource.PhysicalResourceId.length>0);
 return resource.PhysicalResourceId;
}
const hostLogicalId=(name:string)=>'Adaptive'+name.slice('adaptive-rho-dev-adaptive-'.length).replace(/^./,c=>c.toUpperCase())+'OperationalVersion';
const nextLambda=(name:string)=>{const physical=stackPhysicalId(hostLogicalId(name));assert.match(physical??'',new RegExp(`:function:${name}:[1-9][0-9]*$`));let version=Number(String(physical).split(':').at(-1));
 for(;;){const candidate=version+1;try{const found=op(['lambda','get-function','--function-name',name,'--qualifier',String(candidate)]);assert.equal(found.Configuration.Version,String(candidate));version=candidate;}catch(error:any){const message=String(error?.stderr??error?.message??error);if(message.includes('ResourceNotFoundException'))return String(candidate);throw error;}}};
const nextWorkflow=()=>{const arn=`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-adaptive-controller`,physical=stackPhysicalId('AdaptiveControllerWorkflowVersion');assert.match(physical??'',new RegExp(`^${arn.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}:[1-9][0-9]*$`));let version=Number(String(physical).split(':').at(-1));
 for(;;){const candidate=version+1;try{const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',`${arn}:${candidate}`]);assert.equal(found.stateMachineArn,`${arn}:${candidate}`);version=candidate;}catch(error:any){const message=String(error?.stderr??error?.message??error);if(message.includes('StateMachineDoesNotExist')||message.includes('does not exist'))return`${arn}:${candidate}`;throw error;}}};
function priorCoreCompletionDirectory(){
 const recovery=join(base,'adaptive-core-recovery');
 return existsSync(join(recovery,'completion.json'))?recovery:join(base,'adaptive-core');
}
function sourceCoreCompletionDirectory(){return repairedHostWindowRenewal?join(base,`adaptive-core-window-${sourceWindowInvocation}`):priorCoreCompletionDirectory();}
 function predictions(){const recoveryName='adaptive-predictions-recovery.json',standardName='adaptive-predictions.json',windowName=windowInvocation?`adaptive-window-predictions-${windowInvocation}.json`:'adaptive-window-predictions.json',name=windowRecovery?windowName:existsSync(join(base,recoveryName))||stage==='adaptive-core-recovery'?recoveryName:standardName,p=join(base,name);if(existsSync(p))return load(base,name);assert(coreStage);assert.equal(action,'publish');
   if(windowRecovery){const prior=load(sourceCoreCompletionDirectory(),'completion.json'),hosts=watchdogImageDeployment?Object.fromEntries(['controller','gateway','watchdog','completion'].map(k=>[k,`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-adaptive-${k}:${nextLambda(`adaptive-rho-dev-adaptive-${k}`)}`])):prior.hosts,windowStart=Math.floor(Date.now()/1000)+windowLeadSeconds,value={hosts,controllerWorkflowArn:nextWorkflow(),windowStart,deadline:windowStart+3600};save.call(null,'../'+name,value);return value;}
 const hosts=Object.fromEntries(['controller','gateway','watchdog','completion'].map(k=>[k,`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-adaptive-${k}:${nextLambda(`adaptive-rho-dev-adaptive-${k}`)}`])) as unknown as QualifiedAdaptiveHosts;
 const now=Math.floor(Date.now()/1000),windowStart=initialWindowLeadSeconds?now+initialWindowLeadSeconds:now,
  deadline=initialWindowLeadSeconds?windowStart+3600:now+packet.context.timing.maximumServiceWindowSeconds;
 const value={hosts,controllerWorkflowArn:nextWorkflow(),windowStart,deadline};save.call(null,'../'+name,value);return value;}
function coreProjection(before:any){const predicted=predictions(),target=targetAdaptiveProfile(runtimeSource,packet.context.campaignId,packet.context.adaptiveCampaignId);
  if(windowRecovery){const prior=load(sourceCoreCompletionDirectory(),'completion.json'),target=parseAdaptiveRegistryProfile(JSON.stringify(prior.profile),hash(prior.profile));
   if(watchdogImageDeployment){for(const [k,arn]of Object.entries(predicted.hosts))if(k!=='completion')(target as any)[k].functionVersion=String(arn).split(':').at(-1);const hosts=planActiveAdaptiveHosts(before,target,packet.adaptive!.platformImageDigest,packet.adaptive!.watchdogImageDigest,true),controller=planActiveAdaptiveController(hosts.template,target,predicted.hosts,predicted.deadline);return{...controller,profile:target,deadline:predicted.deadline,windowStart:predicted.windowStart,hostVersionLogicalIds:hosts.versionLogicalIds,modified:[...new Set([...hosts.modified,...controller.modified])],added:[...hosts.added,...controller.added],beforeTemplateHash:hash(before),afterTemplateHash:hash(controller.template)};}
   const controller=planActiveAdaptiveController(before,target,predicted.hosts,predicted.deadline);return{...controller,profile:target,deadline:predicted.deadline,windowStart:predicted.windowStart,hostVersionLogicalIds:{},modified:controller.modified,added:controller.added,beforeTemplateHash:hash(before),afterTemplateHash:hash(controller.template)};}
 for(const [k,arn]of Object.entries(predicted.hosts))if(k!=='completion')(target as any)[k].functionVersion=String(arn).split(':').at(-1);target.controller.executionName=packet.context.adaptiveCampaignId;
 return projectActiveAdaptiveCore(before,target,predicted.hosts,predicted.deadline,
  packet.adaptive!.platformImageDigest,packet.adaptive!.watchdogImageDigest);}
 function capsuleBytes(core:any,budgets:any){const now=Math.floor(Date.now()/1000),deadline=core.deadline,boundedWindow=windowRecovery||initialWindowLeadSeconds>0;assert(deadline-now>=(boundedWindow?3000:36000),'insufficient adaptive service window');
 const oldSpec=sourceEnvelope.specification,oldBudget=sourceEnvelope.budget,launchPlan=JSON.parse(artifact(packet.artifacts.launchPlan).toString('utf8'));
 const sourceOperator=JSON.parse(artifact(packet.sourceReceipt.operatorPacket).toString('utf8').replaceAll('<ACCOUNT_ID>',account)),rates={...sourceOperator.plan.budget.rates,id:researchFastPathQualifiedRateIdV2,validUntilEpochSeconds:deadline+3600};
 const parentEnvelope={...sourceOperator.plan.budget.envelope,stages:Object.fromEntries(Object.entries<any>(launchPlan.stages).map(([s,v])=>[s,{imageDigest:v.imageDigest,taskDeadlineSeconds:120}]))};
 const registration={campaignId:packet.context.campaignId,configurationHash:packet.context.configurationHash,envelope:parentEnvelope,rates,deadline};
 const parentReservedMicroUsd=estimateCampaignV2(parentEnvelope,rates,now).reservedMicroUsd;
 assert(parentReservedMicroUsd+packet.context.limits.adaptiveChildMicroUsd<=packet.context.limits.combinedReservationMicroUsd,
  'derived parent and adaptive reservations exceed the approved combined bound');
 const financialAccount={Budget:budgets.find((x:any)=>x.BudgetName==='AdaptiveRhoPlatform-Monthly-20USD')},
  financialDev={Budget:budgets.find((x:any)=>x.BudgetName==='adaptive-rho-dev-monthly-5usd')};
 const assessedCycle=cycleCostReview?inspectScientificCycleCostV2(cycleCostReview,financialAccount,financialDev,
  packet.context.campaignId,now,parentReservedMicroUsd+packet.context.limits.adaptiveChildMicroUsd):undefined;
 const financialRaw=JSON.stringify({schemaVersion:cycleCostReview?'14B.adaptive-financial-evidence.2':'14B.adaptive-financial-evidence.1',
  observedAt:now,account:financialAccount,dev:financialDev,...(cycleCostReview?{cycleReview:cycleCostReview}:{})});
 const specification={...structuredClone(oldSpec),campaign:packet.context.adaptiveCampaignId,deadline,runtime:core.profile.runtime,runtimeInventoryHash:core.profile.runtimeInventoryHash,validatorSourceHash:core.profile.validatorSourceHash,controller:core.profile.controller,gateway:core.profile.gateway,watchdog:{functionVersion:core.profile.watchdog.functionVersion,existingCampaigns:[]}};
  const budget={...structuredClone(oldBudget),windowStart:boundedWindow?predictions().windowStart:now,deadline,rates};
 const controllerDefinition=adaptiveControllerDeploymentDefinition(core.plan).definition,controllerHash=hash(controllerDefinition),financialHash=sha(financialRaw);
 const without:Omit<AdaptiveLaunchEnvelope,'invokerArn'>={schemaVersion:'14B.adaptive-launch-envelope.1',profile:core.profile,configurationHash:packet.context.configurationHash,parentRegistrationIdentityHash:adaptiveParentRegistrationIdentityHash(registration),producerImageDigest:packet.adaptive!.platformImageDigest,parentWorkflowExecutionArn:`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${packet.context.campaignId}`,controllerWorkflowArn:core.controllerWorkflowArn,controllerWorkflowHash:controllerHash,completionFunctionArn:core.plan.completionFunctionArn,completionTimeoutSeconds:core.plan.completionTimeoutSeconds,specification,options:structuredClone(sourceEnvelope.options),budget,financial:{observedAt:now,expiresAt:now+43200,observedAccountCostMicroUsd:assessedCycle?.account.actualMicroUsd??Math.ceil(Number(financialAccount.Budget.CalculatedSpend.ActualSpend.Amount)*1e6),parentReservedMicroUsd,maximumAdditionalMicroUsd:packet.context.limits.adaptiveChildMicroUsd,evidenceHash:financialHash,serviceBoundsHash:hash('PENDING')}};
  const provisional={...without,invokerArn:adaptiveLaunchSelf} as AdaptiveLaunchEnvelope,volume=adaptiveLaunchServiceVolume(provisional);
  if(boundedWindow){assert.equal(deadline-budget.windowStart,3600);assert.equal(volume.calls.watchdog,64);assert.equal(budget.lambdas.watchdog.calls,64);for(const [name,calls]of Object.entries(volume.calls))assert((budget.lambdas as any)[name].calls>=calls,`insufficient ${name} allowance`);assert.equal(oldSpec.cost.maximumMicroUsd,167000);}
  const installed=qualifiedAdaptiveHostEvidence(packet),service:Omit<AdaptiveServiceReview,'invokerArn'>={schemaVersion:'14B.adaptive-service-review.1',kind:'operational-allowances-not-invoice-ceiling',parentCampaign:packet.context.campaignId,adaptiveCampaign:packet.context.adaptiveCampaignId,configurationHash:packet.context.configurationHash,registryProfileHash:hash(core.profile),hostCodeHash:installed.hostCodeHash,hostRuntimeManifestHash:installed.hostRuntimeManifestHash,budgetHash:hash(budget),ratesEvidenceHash:oldSpec.cost.evidenceHash,controllerWorkflowHash:controllerHash,completionFunctionArn:core.plan.completionFunctionArn,deployedLambdaProfiles:structuredClone(budget.lambdas),volume,otherServices:structuredClone(budget.otherServices),observedAt:now,expiresAt:now+43200};
 const serviceRaw=JSON.stringify(service),reviewed={...without,financial:{...without.financial,serviceBoundsHash:sha(serviceRaw)}},raw=JSON.stringify(adaptiveLaunchDeploymentCapsule(reviewed,financialRaw,serviceRaw));return Buffer.from(raw);}
 function launchProjection(before:any){const core=load(coreCompletionDirectory(),'completion.json'),capsule=load(out,'capsule-ack.json'),reference=JSON.stringify({key:capsule.key,version:capsule.versionId,sha256:capsule.sha256,bytes:capsule.bytes}),capsuleRaw=readFileSync(join(out,'capsule.raw.json'),'utf8');assert.equal(sha(capsuleRaw),capsule.sha256);
  const hosts=(repairedHostWindowRenewal||watchdogImageDeployment)?predictions().hosts:windowRecovery?load(priorCoreCompletionDirectory(),'completion.json').hosts:core.hosts;
  const target=parseAdaptiveRegistryProfile(JSON.stringify(core.profile),hash(core.profile));
  if(workerAssemblyEvidence)assert.deepEqual(target.runtime,runtimeSource.runtime,'adaptive core changed the reviewed worker runtime');
  if(workerHashes&&!windowRecovery)assert.equal(target.runtimeInventoryHash,workerHashes.runtimeInventoryHash,
   'adaptive core runtime inventory differs from the exact worker image');
  const planned=applyActiveAdaptiveLaunchBinding(before,{source:sourceProfile,target,configurationHash:packet.context.configurationHash,sourceConfigurationHash:sourceEnvelope.configurationHash,hosts,controllerWorkflowArn:core.controllerWorkflowArn,launchReference:reference,launchCapsuleRaw:capsuleRaw,month:packet.adaptive!.month,platformImageDigest:packet.adaptive!.platformImageDigest,workerAssemblySha256});
 return{...planned,beforeTemplateHash:hash(before),afterTemplateHash:hash(planned.template),reference};}
 function coreCompletionDirectory(){if(stage==='adaptive-launch-window')return join(base,windowInvocation?`adaptive-core-window-${windowInvocation}`:'adaptive-core-window');return priorCoreCompletionDirectory();}
function projection(before:any){return coreStage?coreProjection(before):launchProjection(before);}
 function exactWorkflowVersionDependency(r:any,detailedView:boolean){if(r.LogicalResourceId!=='AdaptiveControllerWorkflowVersion'||r.ResourceType!=='AWS::StepFunctions::StateMachineVersion'||r.Action!=='Modify'||r.Replacement!=='Conditional'||JSON.stringify(r.Scope)!=='["Properties"]')return false;const details=r.Details??[];
 const dependency=(d:any)=>d.Target?.Attribute==='Properties'&&d.Target?.Name==='StateMachineRevisionId'&&d.Target?.RequiresRecreation==='Always'&&d.Evaluation==='Dynamic'&&d.ChangeSource==='ResourceAttribute'&&d.CausingEntity==='AdaptiveControllerWorkflow.StateMachineRevisionId';
 const direct=(d:any)=>d.Target?.Attribute==='Properties'&&d.Target?.Name==='StateMachineRevisionId'&&d.Target?.RequiresRecreation==='Always'&&d.Evaluation==='Dynamic'&&d.ChangeSource==='DirectModification'&&d.CausingEntity===undefined;
 return detailedView?details.length===2&&details.some(dependency)&&details.some(direct):details.length===1&&dependency(details[0]);}
function review(before:any,p:any,standard:any,detailed:any,proposed:any){assert.deepEqual(proposed,p.template,'proposed adaptive template differs');assert.equal(standard.ChangeSetId,detailed.ChangeSetId);const changed=Object.keys(p.template.Resources).filter(id=>hash(before.Resources[id])!==hash(p.template.Resources[id]));const seen=new Set<string>();
 for(const view of [standard,detailed])for(const row of view.Changes){const r=row.ResourceChange,id=r.LogicalResourceId;assert.equal(row.Type,'Resource');assert(!seen.has(`${view===standard?'s':'d'}:${id}`));seen.add(`${view===standard?'s':'d'}:${id}`);if(changed.includes(id)){assert(['Add','Modify'].includes(r.Action),`unexpected adaptive action ${id}`);continue;}assert.deepEqual(proposed.Resources[id],before.Resources[id],`passive adaptive dependency changed: ${id}`);if(exactWorkflowVersionDependency(r,view===detailed))continue;assert.equal(r.Action,'Modify');assert.notEqual(r.Replacement,'True');assert(r.Details?.every((d:any)=>d.Evaluation==='Static'||d.ChangeSource==='ResourceAttribute'),`unreviewed passive adaptive effect: ${id}`);}
 for(const id of changed)assert([...seen].some(x=>x.endsWith(':'+id)),`missing adaptive effect: ${id}`);return{reviewPassed:true,changed};}
function waitStable(){for(let i=0;i<160;i++){const d=assumed('deploy-role'),s=cli(['cloudformation','describe-stacks','--stack-name',stack],d.env).Stacks[0].StackStatus;if(s==='UPDATE_COMPLETE')return d;if(s.includes('ROLLBACK')||s.endsWith('_FAILED'))throw Error(`adaptive stack failed: ${s}`);assert(['UPDATE_IN_PROGRESS','UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'].includes(s));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);}throw Error('adaptive stack did not stabilize');}
async function main(){
 if(action==='publish'||action==='capsule'){
  for(const imageDigest of new Set([packet.adaptive!.platformImageDigest,packet.adaptive!.watchdogImageDigest])){
   const images=op(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageDigest='+imageDigest]).imageDetails;
   assert.equal(images.length,1);
   assert.equal(images[0].imageDigest,imageDigest);
   assertLambdaImageManifest(images[0].imageManifestMediaType);
  }
 }
 if(!coreStage&&action==='capsule'){
  const f=fresh();
  assertResearchFastPathTemplateQuota(f.before,1); // The launch deployment adds one Lambda version.
  const core=load(coreCompletionDirectory(),'completion.json'),bytes=capsuleBytes(core,f.budgets),digest=sha(bytes),key=`adaptive-launch/${packet.context.campaignId}/${digest.slice(7)}.json`,bucket=`adaptive-rho-dev-artifacts-${account}-${region}`;
  assert(!existsSync(join(out,'capsule-intent.json')));saveRaw('capsule.raw.json',bytes);save('capsule-intent.json',{packetHash,key,sha256:digest,bytes:bytes.length,at:new Date().toISOString()});
  const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile',profile,'--format','process'],{encoding:'utf8',windowsHide:true})),s3=new S3Client({region,maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
  try{const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(digest.slice(7),'hex').toString('base64')}));assert(put.VersionId);const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert(got.Body);const body=Buffer.from(await got.Body.transformToByteArray());assert.deepEqual(body,bytes);save('capsule-ack.json',{key,versionId:put.VersionId,sha256:digest,bytes:bytes.length,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});}finally{s3.destroy();}console.log(JSON.stringify({stage,action,status:'PASS',sha256:digest,awsWrites:1}));return;
 }
 const f=fresh(action==='verify'),baseline=action==='verify'?load(out,'baseline.json'):f.before,p:any=projection(baseline),name=`research-fast-path-${stage}-${p.afterTemplateHash.slice(7,23)}`,key=p.afterTemplateHash.slice(7)+'.json',bucket=`cdk-hnb659fds-assets-${account}-${region}`;
 assertResearchFastPathTemplateQuota(p.template);
 if(action==='publish'){const bytes=Buffer.from(JSON.stringify(p.template));assert.equal(sha(bytes),p.afterTemplateHash);assert(!existsSync(join(out,'publish-intent.json')));save('baseline.json',f.before);save('projection.json',p.template);save('metadata.json',{name,key,beforeTemplateHash:p.beforeTemplateHash,afterTemplateHash:p.afterTemplateHash});save('publish-intent.json',{name,key,sha256:p.afterTemplateHash,bytes:bytes.length,at:new Date().toISOString()});const pub=assumed('file-publishing-role'),s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});try{const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(p.afterTemplateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId);const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert(got.Body);assert.deepEqual(Buffer.from(await got.Body.transformToByteArray()),bytes);save('publish-ack.json',{key,versionId:put.VersionId,hash:p.afterTemplateHash,at:new Date().toISOString()});}finally{s3.destroy();}console.log(JSON.stringify({stage,action,status:'PASS',awsWrites:1}));return;}
 const meta=load(out,'metadata.json');assert.equal(meta.afterTemplateHash,p.afterTemplateHash);
 if(action==='create'){const pub=load(out,'publish-ack.json');assert(!existsSync(join(out,'create-intent.json')));save('create-intent.json',{name,templateHash:p.afterTemplateHash,at:new Date().toISOString()});const s=f.current,ack=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(pub.versionId)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[])],f.deploy.env);save('create-ack.json',{name,changeSetId:ack.Id,stackId:ack.StackId,at:new Date().toISOString()});console.log(JSON.stringify({stage,action,status:'PASS',awsWrites:1}));return;}
 const created=load(out,'create-ack.json');if(action==='verify'){assert(existsSync(join(out,'execute-intent.json')));const stable=waitStable(),after=template(stack,stable.env);assert.equal(hash(after),p.afterTemplateHash);const result:any={stage,templateHash:p.afterTemplateHash,at:new Date().toISOString()};if(coreStage){result.hosts={};for(const [kind,id]of Object.entries(p.hostVersionLogicalIds)){const arn=stackPhysicalId(String(id),stable.env);assert.match(arn??'',new RegExp(`:adaptive-rho-dev-adaptive-${kind}:[1-9][0-9]*$`));assert.equal(op(['lambda','get-function','--function-name',arn]).Configuration.State,'Active');assert.equal(arn,(predictions().hosts as any)[kind]);result.hosts[kind]=arn;}const workflow=stackPhysicalId(p.workflowVersionLogicalId,stable.env);assert.equal(workflow,predictions().controllerWorkflowArn);const described=op(['stepfunctions','describe-state-machine','--state-machine-arn',workflow]);assert.deepEqual(JSON.parse(described.definition),p.template.Resources.AdaptiveControllerWorkflow.Properties.Definition);result.controllerWorkflowArn=workflow;result.profile=p.profile;result.plan=p.plan;result.deadline=p.deadline;}else{const launch=stackPhysicalId(p.launchVersionLogicalId,stable.env);assert.match(launch??'',/:adaptive-rho-dev-adaptive-launch:[1-9][0-9]*$/);const found=op(['lambda','get-function','--function-name',launch]);assert.equal(found.Configuration.State,'Active');assert.deepEqual(found.Configuration.Environment,p.template.Resources.AdaptiveLaunchFunction.Properties.Environment);result.launchArn=launch;result.reference=p.reference;}save('completion.json',result);console.log(JSON.stringify({stage,action,status:'PASS',...result}));return;}
 cli(['cloudformation','wait','change-set-create-complete','--stack-name',stack,'--change-set-name',name],f.deploy.env);const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--no-include-property-values'],f.deploy.env),detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],f.deploy.env),proposed=template(stack,f.deploy.env,name),reviewed=review(f.before,p,standard,detailed,proposed),reviewRecord={name,changeSetId:created.changeSetId,standardHash:hash(standard),detailedHash:hash(detailed),reviewed,at:new Date().toISOString()};
 if(action==='review'){save('review.json',reviewRecord);console.log(JSON.stringify({stage,action,status:'PASS',effectsHash:hash(reviewed),awsWrites:0}));return;}const prior=load(out,'review.json');assert.equal(prior.standardHash,reviewRecord.standardHash);assert.equal(prior.detailedHash,reviewRecord.detailedHash);assert.equal(action,'execute');assert(!existsSync(join(out,'execute-intent.json')));save('execute-intent.json',{name,changeSetId:created.changeSetId,templateHash:p.afterTemplateHash,at:new Date().toISOString()});cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,'--client-request-token',name],f.deploy.env);save('execute-ack.json',{name,accepted:true,at:new Date().toISOString()});console.log(JSON.stringify({stage,action,status:'ACCEPTED',awsWrites:1}));
}
main().catch((e:any)=>{console.error(redact({stage,action,status:'STOPPED',error:e?.stderr?.toString()??e?.message??String(e),stack:e?.stack}));process.exitCode=1;});
