/** Offline check of the deployment renderer and execution/reduction on exact cached images. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,unlinkSync,rmdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {buildSync} from 'esbuild';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adoptQualifiedAdaptiveWorkerRevision,bindQualifiedAdaptiveWorkerEvidence,projectActiveAdaptiveCore,
 targetAdaptiveProfile,type QualifiedAdaptiveHosts} from '../lib/research-fast-path-adaptive-binding.js';
import {assertActiveParentAdaptiveBindingsV2,assertActiveParentVerificationThrottleRetryV2,assertAdaptiveControllerCompletionBindingV2,planActiveParentCompletionRenewalV2,planActiveParentDispatcherRenewalV2} from '../lib/scientific-active-parent-rebind-v2.js';
import {reviewTechnicalE2eWorkflowCalls} from '../lib/technical-e2e-workflow-bindings.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {scientificObserverWorkflowV2} from '../lib/scientific-observer-workflow-v2.js';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {assertResearchFastPathTemplateQuota,retainedScientificVersionFunctionName} from '../lib/research-fast-path-template-quota.js';

const [packetPath,previousRun,qaPath,reportPath,...extra]=process.argv.slice(2);
assert(packetPath&&previousRun&&qaPath&&reportPath&&extra.length===0,
 'expected packet, previous campaign journal, local fixture directory and output report');
const root=resolve(__dirname,'../..');
function local(path:string){
 const absolute=resolve(root,path);
 assert(absolute.startsWith(root+sep),'repository-local path required');
 return absolute;
}
const read=(path:string)=>readFileSync(local(path));
const json=(path:string)=>JSON.parse(read(path).toString('utf8'));
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const pinned=(ref:{path:string;sha256:string})=>{
 const bytes=read(ref.path);assert.equal(contentHash(bytes),ref.sha256,'packet artifact differs');
 return bytes.toString('utf8');
};

const packet= parseResearchFastPathQualifiedPacket(json(packetPath));
const context=packet.context, adaptive=packet.adaptive;
assert(adaptive?.workerAssemblyEvidence&&adaptive.hostCodeHash&&adaptive.hostRuntimeManifestHash&&packet.artifacts.adaptiveSourceCapsule);
assert.equal(adaptive.watchdogImageDigest,adaptive.platformImageDigest,'separate watchdog image needs its own isolated replay');
const actualProfile=JSON.parse(JSON.parse(pinned(packet.artifacts.adaptiveSourceCapsule)).envelope).profile;
const hydrate=(raw:string)=>JSON.parse(raw.replaceAll('<ACCOUNT_ID>',context.account));
const workerProfile=adaptive.workerRenewal
 ?adoptQualifiedAdaptiveWorkerRevision(actualProfile,hydrate(pinned(adaptive.workerRenewal))):actualProfile;
const workerEvidence=JSON.parse(pinned(adaptive.workerAssemblyEvidence));
const binding=bindQualifiedAdaptiveWorkerEvidence(workerProfile,workerEvidence);
const target=targetAdaptiveProfile(binding.profile,context.campaignId,context.adaptiveCampaignId);
assert.deepEqual(json(join(qaPath,'worker-assembly-evidence.json')),workerEvidence,'offline worker evidence differs from packet');
const recoveredCore=join(previousRun,'adaptive-core-recovery/completion.json');
const coreReceipt=existsSync(local(recoveredCore))?recoveredCore:join(previousRun,'adaptive-core/completion.json');
const prior=hydrate(read(coreReceipt).toString('utf8'));
assert.equal(prior.profile.parentCampaign,actualProfile.parentCampaign);
const hosts=Object.fromEntries(Object.entries(prior.hosts).map(([role,arn])=>{
 assert.equal(typeof arn,'string');
 const match=/^(arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-adaptive-(controller|gateway|watchdog|completion):)([1-9][0-9]*)$/.exec(arn as string);
 assert(match&&match[2]===role&&String(arn).split(':')[4]===context.account);
 return [role,match[1]+(Number(match[3])+1)];
})) as unknown as QualifiedAdaptiveHosts;
assert.deepEqual(Object.keys(hosts).sort(),['completion','controller','gateway','watchdog']);

const baseline=hydrate(read(join(previousRun,'adaptive-launch/projection.json')).toString('utf8'));
const proof=hydrate(read(join(dirname(packetPath),'retain-proof.json')).toString('utf8'));
assert.equal(proof.campaign,context.campaignId);
assert.equal(proof.expectedLiveTemplateHash,hash(baseline),'recorded baseline differs from Retain proof');
for(const row of proof.retainedRemovals){
 const resource=baseline.Resources[row.logicalId];
 const family=retainedScientificVersionFunctionName(row.logicalId);
 assert(row.arn.startsWith('arn:aws:lambda:us-east-1:'+context.account+':function:'+family+':'));
 assert.equal(hash(resource),row.resourceHash);
 assert.equal(resource.Type,'AWS::Lambda::Version');
 assert.equal(resource.DeletionPolicy,'Retain');
 assert.equal(resource.UpdateReplacePolicy,'Retain');
 delete baseline.Resources[row.logicalId];
}
assert.equal(hash(baseline),proof.expectedCompactionTemplateHash);
const deadline=Math.floor(Date.now()/1000)+4800;
const projection=projectActiveAdaptiveCore(baseline,target,hosts,deadline,adaptive.platformImageDigest,adaptive.watchdogImageDigest);
const projectedResources=assertResearchFastPathTemplateQuota(projection.template);
assertResearchFastPathTemplateQuota(projection.template,1); // Adaptive launch publishes one retained version.
const parentBaseline=hydrate(read(join(previousRun,'parent/projection.json')).toString('utf8'));
const parentDefinition=(template:any)=>JSON.parse(template.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString
 ['Fn::Join'][1].map((part:unknown)=>{
  if(typeof part==='string')return part;
  assert.deepEqual(part,{'Fn::GetAtt':['ScientificV2GateBCAB9F22','Arn']},'unknown parent template intrinsic');
  const gate=template.Resources.ScientificV2GateBCAB9F22;
  assert.equal(gate.Type,'AWS::Lambda::Function');
  assert.equal(gate.Properties.FunctionName,'adaptive-rho-dev-scientific-v2-gate');
  return `arn:aws:lambda:us-east-1:${context.account}:function:${gate.Properties.FunctionName}`;
 }).join(''));
const oldParent=parentDefinition(parentBaseline).States;
const dispatcher=context.runtime.lambdaVersions.dispatcher,previousLaunch=oldParent.DispatchExecution.Parameters.FunctionName;
const launch=previousLaunch.replace(/:([1-9][0-9]*)$/,(_:string,version:string)=>':'+(Number(version)+1));
const dispatch=planActiveParentDispatcherRenewalV2(parentBaseline,hash(parentBaseline),
 oldParent.DispatchGeneration.Parameters.FunctionName,dispatcher,{oldArn:previousLaunch,newArn:launch});
const completion=hosts.completion,parentPins={dispatcher,launch,completion};
const repairedParent=planActiveParentCompletionRenewalV2(dispatch.template,dispatch.afterTemplateHash,parentPins);
const parent=parentDefinition(repairedParent.template);
const parentPolicy=repairedParent.template.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument;
assertActiveParentAdaptiveBindingsV2(parent,parentPolicy,parentPins);
assertActiveParentVerificationThrottleRetryV2(parent);
const adaptiveDefinition=projection.template.Resources.AdaptiveControllerWorkflow.Properties.Definition;
assertAdaptiveControllerCompletionBindingV2(adaptiveDefinition,completion);
const scientific=context.runtime.lambdaVersions;
const workflowCalls=reviewTechnicalE2eWorkflowCalls({parent,adaptive:adaptiveDefinition,
 observer:scientificObserverWorkflowV2(scientific.observer),launch:scientificLaunchWorkflowV2(scientific.controller),
 companion:finalizerCompanionDefinitionV2({campaignId:context.campaignId,configurationHash:context.configurationHash,functionArn:scientific.finalizer})},
 {gate:`arn:aws:lambda:us-east-1:${context.account}:function:adaptive-rho-dev-scientific-v2-gate`,dispatcher,launch,completion,
 scientificController:scientific.controller,scientificObserver:scientific.observer,scientificFinalizer:scientific.finalizer,
 adaptiveController:hosts.controller,maximumTicks:projection.plan.maximumTicks});
const completionVersion=completion.split(':').at(-1)!;
assertResearchFastPathTemplateQuota(repairedParent.template);

for(const role of ['Controller','Gateway','Watchdog','Completion']){
 const variables=projection.template.Resources['Adaptive'+role+'Function'].Properties.Environment.Variables;
 const key=role==='Completion'?'ADAPTIVE_RHO_COMPLETION_PROFILE':'ADAPTIVE_RHO_REGISTRY_PROFILE';
 assert.equal(contentHash(Buffer.from(variables[key])),variables[key+'_HASH']);
 assert.equal(JSON.parse(variables[key]).runtimeInventoryHash,binding.runtimeInventoryHash,'projected host inventory differs from worker');
}
const projected=projection.plan.profile.runtimeInventoryHash;
assert.equal(projected,binding.runtimeInventoryHash);

const docker=(args:string[],timeout=120000)=>execFileSync('docker',args,{encoding:'utf8',windowsHide:true,timeout,
 maxBuffer:16e6,stdio:['ignore','pipe','pipe']}).trim();
const inspect=(image:string)=>JSON.parse(docker(['image','inspect',image]))[0];
const repository=context.account+'.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@';
const hostImage=repository+adaptive.platformImageDigest,workerImage=repository+target.runtime.imageDigest;
for(const image of [hostImage,workerImage]){
 const cached=inspect(image);assert(cached.RepoDigests.includes(image)&&cached.Architecture==='amd64','exact local image required');
}
const dbImage=inspect('amazon/dynamodb-local:latest').Id;
const fixtureRaw=read(join(qaPath,'fixture.json')),fixture=JSON.parse(fixtureRaw.toString('utf8'));
const registeredWorker=baseline.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions;
assert.equal(registeredWorker.length,1);
assert.equal(registeredWorker[0].Image,workerImage,'template task image differs from reviewed worker');
const installedHostManifest=docker(['run','--pull','never','--rm','--network','none','--read-only',
 '--entrypoint','/usr/bin/sha256sum',hostImage,'/app/host-runtime.json']);
assert.equal('sha256:'+installedHostManifest.split(/\s+/)[0],adaptive.hostRuntimeManifestHash,'host runtime manifest differs from packet');
const workerBundleHash=contentHash(read(join(qaPath,'worker.cjs')));
const installedWorkerBundle=docker(['run','--pull','never','--rm','--network','none','--read-only',
 '--entrypoint','/usr/bin/sha256sum',workerImage,'/app/worker.cjs']);
assert.equal('sha256:'+installedWorkerBundle.split(/\s+/)[0],workerBundleHash,'offline worker JS differs from installed image');
const scratch=mkdtempSync(join(tmpdir(),'adaptive-stage5-'));
const bundle=join(scratch,'verify.cjs'), suffix=randomUUID().slice(0,12);
const db='adaptive-replay-db-'+suffix,seed='adaptive-replay-worker-'+suffix;
let hasDb=false,hasSeed=false;
try{
 buildSync({entryPoints:[local('infra/scripts/verify-adaptive-stage5-container.ts')],outfile:bundle,bundle:true,
  platform:'node',target:'node22',format:'cjs',legalComments:'none'});
 docker(['run','--pull','never','--detach','--name',db,'--network','none',dbImage,'-jar','DynamoDBLocal.jar','-inMemory','-sharedDb']);
 hasDb=true;
 docker(['create','--pull','never','--name',seed,'--network','none',workerImage]);hasSeed=true;
 docker(['exec',db,'sh','-c','i=0; while [ $i -lt 25 ]; do grep -q :1F40 /proc/net/tcp* && exit 0; i=$((i+1)); sleep 1; done; exit 1'],35000);
 const result=JSON.parse(docker(['run','--rm','--pull','never','--network','container:'+db,
  '--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1','--volumes-from',seed,
  '--mount','type=bind,source='+local(qaPath)+',target=/qa,readonly',
  '--mount','type=bind,source='+bundle+',target=/check/verify.cjs,readonly',
  '--env','ADAPTIVE_STAGE5_WORKER_BUNDLE_HASH='+workerBundleHash,
  '--env','ADAPTIVE_DP_REPLAY_EVIDENCE=/qa/worker-assembly-evidence.json',
  '--env','ADAPTIVE_STAGE5_PROJECTED_INVENTORY_HASH='+projected,
  '--env','ADAPTIVE_STAGE5_PROJECTED_COMPLETION_VERSION='+completionVersion,
  '--env','ADAPTIVE_STAGE5_PARENT_VERIFY_OPERATION='+parent.States.VerifyAdaptivePair.Parameters.Payload.operation,
  '--entrypoint','/usr/local/bin/node',hostImage,'/check/verify.cjs',adaptive.hostCodeHash,contentHash(fixtureRaw)],205000));
 assert.equal(result.status,'PASS_INSTALLED_ADAPTIVE_STAGE5_TO_PAIR');
 assert.equal(result.projectedInventoryVerified,true);
 assert.equal(result.verifiedCompletionVersion,completionVersion);
 assert.equal(result.runtimeInventoryHash,projected);
 assert.equal(result.completedLocalWorkers,2);
 assert.equal(result.callbacks,1);
 assert.deepEqual(result.verifiedStages,['execution','reduction']);
 assert.equal(result.awsCalls,0);
 const report={status:'PASS_OFFLINE_DEPLOYMENT_PROJECTION_AND_STAGE5_6',candidate:context.campaignId,
  fixtureCampaign:fixture.campaign,fixtureObjects:Object.keys(fixture.objects).length,packetHash:contentHash(read(packetPath)),
  hostImageDigest:adaptive.platformImageDigest,hostRuntimeManifestHash:adaptive.hostRuntimeManifestHash,
  workerImageDigest:target.runtime.imageDigest,workerBundleHash,localDynamoDbImageId:dbImage,
  replayRunnerHash:contentHash(read('infra/scripts/verify-qualified-adaptive-stage5-replay.ts')),
  deploymentRendererHash:contentHash(read('infra/lib/research-fast-path-adaptive-binding.ts')),
  projectedCoreTemplateHash:projection.afterTemplateHash,projectedResources,projectedParentTemplateHash:repairedParent.afterTemplateHash,
  projectedParentCompletionVersion:completionVersion,workflowCalls,qualification:result,awsCalls:0,awsWrites:0};
 writeFileSync(local(reportPath),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({status:report.status,candidate:report.candidate,fixtureCampaign:report.fixtureCampaign,
  workers:result.completedLocalWorkers,callbacks:result.callbacks,stages:result.verifiedStages,awsCalls:0}));
}finally{
 if(hasSeed)docker(['rm','--force','--volumes',seed]);
 if(hasDb)docker(['rm','--force','--volumes',db]);
 try{unlinkSync(bundle);}catch(error:any){if(error?.code!=='ENOENT')throw error;}
 rmdirSync(scratch);
}

