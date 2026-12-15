import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {buildPilotOperatorPacketV2,reviewPilotOperatorPacketV2,type PilotDeploymentEvidenceV1} from './pilot-operator-packet.js';
import {resolvePilotRelease,type PilotPublicationReceipt} from './pilot-release-resolver.js';
import {assertResearchFastPathTemplateQuota} from './research-fast-path-template-quota.js';
import {assertPilotReadinessPinsV2} from './scientific-pilot-live-qualification-v2.js';
import {composePilotFundingV2} from './scientific-pilot-funding-v2.js';

type Release = Parameters<typeof resolvePilotRelease>[0];
type RecordValue = Record<string,unknown>;
type FunctionReadback = {Configuration:RecordValue;Code?:{ResolvedImageUri?:string}};
type ZipHost = 'controller'|'dispatcher'|'observer'|'finalizer'|'v2-gate';
type Plane = keyof PilotDeploymentEvidenceV1['templates'];

export const scientificOperatorFunctionFieldsV2 = ['FunctionArn','Version','CodeSha256','Runtime','Role','Handler',
 'Timeout','MemorySize','Environment','Architectures','PackageType','VpcConfig','EphemeralStorage'] as const;
export const scientificOperatorWorkflowFieldsV2 = ['stateMachineArn','definition','roleArn','type','loggingConfiguration','tracingConfiguration'] as const;
const select=(value:RecordValue,fields:readonly string[])=>Object.fromEntries(fields
 .filter(field=>value[field]!==undefined).map(field=>[field,value[field]]));

export interface PilotReceiptPacketInputV2 {
 release:Omit<Release,'commissioning'> & {commissioning:NonNullable<Release['commissioning']>};
 executionName:string;
 now:number;
 deadline:number;
 rateExpiry:number;
 launchPlanReceipt:PilotPublicationReceipt;
 readiness:NonNullable<PilotDeploymentEvidenceV1['pilotReadiness']>;
 expectedZipHashes:Record<ZipHost,string>;
 expectedValidatorImageDigest:string;
 templates:Record<Plane,{expectedHash:string;observed:{Resources:RecordValue}}>;
 functions:FunctionReadback[];
 workflows:RecordValue[];
}

/** Bind independent release expectations to post-deploy receipts. The operator
 * still fetches live evidence before any mutation. */
export function assemblePilotReceiptPacketV2(input:PilotReceiptPacketInputV2){
 const {release,launchPlanReceipt,now,deadline,rateExpiry,executionName}=input;
 const resolved=resolvePilotRelease(release),launch=resolved.plan,account=launch.account;
 const readiness=assertPilotReadinessPinsV2(input.readiness,account);
 const lambda='arn:aws:lambda:us-east-1:'+account+':function:', scientific=lambda+'adaptive-rho-dev-scientific-';
 const state='arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-scientific-';
 const repository=account+'.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@';
 const digestPattern=/^sha256:[a-f0-9]{64}$/;
 assert.equal(launchPlanReceipt.key,'scientific-v2/launch-plans/'+launch.campaignId+'/'+resolved.planHash.slice(7)+'.json');
 assert.equal(launchPlanReceipt.sha256,resolved.planHash,'launch-plan object hash disagrees with the release');
 assert.equal(launchPlanReceipt.bytes,resolved.planBytes.length,'launch-plan object size disagrees with the release');
 assert.match(input.expectedValidatorImageDigest,digestPattern);
 const qualified=(arn:unknown,base:string)=>{
  if(typeof arn!=='string'||!arn.startsWith(base+':'))return false;
  return /^[1-9][0-9]*$/.test(arn.slice(base.length+1));
 };
 const functionFor=(base:string,exact:boolean)=>{
  const candidates=input.functions.filter(({Configuration:v})=>exact?v.FunctionArn===base:qualified(v.FunctionArn,base));
  assert.equal(candidates.length,1,'missing or ambiguous function readback for '+base);
  const receipt=candidates[0],cfg=receipt.Configuration;
  assert.equal(cfg.State,'Active');
  assert.equal(cfg.LastUpdateStatus,'Successful');
  assert.equal(cfg.Version,exact&&base.endsWith('v2-gate')?'$LATEST':String(cfg.FunctionArn).split(':').at(-1));
  return receipt;
 };
 const zipHost=(host:ZipHost)=>{
  const hash=input.expectedZipHashes[host];
  assert.match(hash,digestPattern);
  const cfg=functionFor(scientific+host,host==='v2-gate').Configuration;
  assert.equal(cfg.PackageType,'Zip');
  assert.equal(cfg.CodeSha256,Buffer.from(hash.slice(7),'hex').toString('base64'),'function ZIP digest drift for '+host);
  return cfg;
 };
 const controller=zipHost('controller'),dispatcher=zipHost('dispatcher'),observer=zipHost('observer'),
  finalizer=zipHost('finalizer'),gate=zipHost('v2-gate');
 const validator=functionFor(scientific+'validator',false);
 assert.equal(validator.Configuration.PackageType,'Image');
 assert.equal(validator.Code?.ResolvedImageUri,repository+input.expectedValidatorImageDigest,'validator OCI digest drift');
 const watchdog=functionFor(readiness.watchdogArn,true);
 assert.equal(watchdog.Configuration.PackageType,'Image');
 assert.equal(watchdog.Configuration.MemorySize,512);
 assert.equal(watchdog.Configuration.Timeout,55);
 assert.equal(watchdog.Code?.ResolvedImageUri,repository+readiness.watchdogImageDigest,'watchdog OCI digest drift');

 const workflowFor=(name:string,exact=false)=>{
  const base=state+name;
  const candidates=input.workflows.filter(w=>exact?w.stateMachineArn===base:qualified(w.stateMachineArn,base));
  assert.equal(candidates.length,1,'missing or ambiguous workflow readback for '+base);
  assert.equal(candidates[0].status,'ACTIVE');
  return candidates[0];
 };
 const launchWorkflow=workflowFor('launch'),observerWorkflow=workflowFor('observer'),
  companion=workflowFor('finalizer-companion'),parent=workflowFor('v2',true);
 const templateHash=(plane:Plane)=>{
  const {expectedHash,observed}=input.templates[plane];
  const hash=contentHash(Buffer.from(JSON.stringify(observed)));
  assert.equal(hash,expectedHash,'observed '+plane+' differs from the reviewed deployment');
  assertResearchFastPathTemplateQuota(observed);
  return hash;
 };
 const quoteBytes=Buffer.from(release.commissioning.quoteBytes);
 const commissioning={
  input:{...release.commissioning.input,timing:{...release.commissioning.input.timing,configurationHash:launch.configurationHash}},
  frozenQuote:JSON.parse(quoteBytes.toString('utf8')),
  profileHash:release.manifest.profile_hash as string,
 };
 const budget=composePilotFundingV2({launch,planVersionId:launchPlanReceipt.version_id,commissioning,now,deadline,rateExpiry,
  pins:{controllerArn:String(controller.FunctionArn),launchWorkflowArn:String(launchWorkflow.stateMachineArn),
   observerArn:String(observer.FunctionArn),observerWorkflowArn:String(observerWorkflow.stateMachineArn),
   validatorArn:String(validator.Configuration.FunctionArn),validatorImageDigest:input.expectedValidatorImageDigest,
   validatorScopeHash:resolved.scopeHash,finalizerArn:String(finalizer.FunctionArn)}});
 const deployment:PilotDeploymentEvidenceV1={
  schema:'14B.operator-deployment.1',
  functions:[controller,dispatcher,observer,finalizer,gate,validator.Configuration].map(cfg=>select(cfg,scientificOperatorFunctionFieldsV2)),
  templates:{ExecutionPlane:templateHash('ExecutionPlane'),ControlPlane:templateHash('ControlPlane')},
  workflows:[launchWorkflow,observerWorkflow,companion,parent].map(w=>select(w,scientificOperatorWorkflowFieldsV2)),
  pilotReadiness:readiness,
 };
 const packet=buildPilotOperatorPacketV2({account,launch,budget,deployment,executionName,now,commissioning,
  dispatcherArn:String(dispatcher.FunctionArn),companionArn:String(companion.stateMachineArn),gateCodeSha256:input.expectedZipHashes['v2-gate']});
 return reviewPilotOperatorPacketV2(packet,account,now);
}
