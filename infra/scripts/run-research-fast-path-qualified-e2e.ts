/** Canonical entry point for every new technical E2E. The first operation is
 * always a complete packet/material verification; AWS mutation transport is
 * not constructed until this gate passes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {qualifyCampaignBindings} from '../lib/research-fast-path-local-qualification.js';
import {adaptiveDpAssemblyHash} from '../lib/adaptive-dp-iam.js';
import {adoptQualifiedAdaptiveWorkerRevision} from '../lib/research-fast-path-adaptive-binding.js';

const [command,packetRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const deployment=/^deployment:(validator|finalizer|companion|registered-hosts|remaining-workflows|parent):(publish|create|review|execute|verify)$/.exec(command);
const adaptive=/^adaptive:(core|core-recovery|launch):(capsule|publish|create|review|execute|verify)$/.exec(command);
assert(['prewrite-qualify','publish-validator-image','reconcile-validator-image','publish-finalizer-zip','reconcile-finalizer-zip','materialize','reconcile-materialization'].includes(command)||deployment||adaptive,'unsupported qualified E2E operation');
assert(packetRelative&&!packetRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(packetRelative),'repository-relative packet path required');
const root=resolve(__dirname,'../..'),within=(relative:string)=>{const path=resolve(root,relative);assert(path.startsWith(root+sep));return path;};
const bytes=readFileSync(within(packetRelative)),packetSha256='sha256:'+createHash('sha256').update(bytes).digest('hex'),approvedPacket=parseResearchFastPathQualifiedPacket(JSON.parse(bytes.toString('utf8')));
const materialization=resolve(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${approvedPacket.context.campaignId}`,'materialization','completion.json');
let packet=approvedPacket,executionPacketRelative=packetRelative;
if(deployment||adaptive){assert(existsSync(materialization),'qualified materialization completion absent');const receipt=JSON.parse(readFileSync(materialization,'utf8'));assert.equal(receipt.sourcePacketSha256,packetSha256);const derived=readFileSync(within(receipt.derivedPacket.path));assert.equal('sha256:'+createHash('sha256').update(derived).digest('hex'),receipt.derivedPacket.sha256);packet=parseResearchFastPathQualifiedPacket(JSON.parse(derived.toString('utf8')));executionPacketRelative=receipt.derivedPacket.path;}
const artifactBytes=(reference:{path:string;sha256:string})=>{const body=readFileSync(within(reference.path));const digest='sha256:'+createHash('sha256').update(body).digest('hex');assert.equal(digest,reference.sha256,`artifact hash mismatch: ${reference.path}`);return body;};
const json=(reference:{path:string;sha256:string})=>JSON.parse(artifactBytes(reference).toString('utf8'));
if(packet.adaptive?.workerAssemblyEvidence){
  const source=JSON.parse(json(packet.artifacts.adaptiveSourceCapsule!).envelope).profile;
  const runtime=packet.adaptive.workerRenewal?adoptQualifiedAdaptiveWorkerRevision(source,JSON.parse(
    artifactBytes(packet.adaptive.workerRenewal).toString('utf8').replaceAll('<ACCOUNT_ID>',packet.context.account))).runtime:source.runtime;
  adaptiveDpAssemblyHash(json(packet.adaptive.workerAssemblyEvidence),runtime);
}
if(packet.adaptive?.cycleCostReview){
  const review=json(packet.adaptive.cycleCostReview);
  assert.equal(review.campaignId,packet.context.campaignId);
  assert.equal(review.month,packet.adaptive.month);
}
const launchPlan=json(packet.artifacts.launchPlan),validatorScope=json(packet.artifacts.validatorScope),validatorImageManifest=json(packet.artifacts.validatorImageManifest),routing=json(packet.artifacts.routing),iamDocuments=json(packet.artifacts.iamMatrix);
const finalizerZip=artifactBytes(packet.artifacts.finalizerZip);assert(finalizerZip.length>0&&finalizerZip.subarray(0,2).toString('binary')==='PK','invalid finalizer ZIP');
const qualification=qualifyCampaignBindings({context:packet.context,launchPlan,validatorScope,validatorImageManifest,
  routingProfile:routing.profile,routingBinding:routing.binding,workflowInput:packet.workflowInput,iamDocuments});
const result={status:'PASS',operation:'prewrite-qualify',packetSha256,
  campaignId:packet.context.campaignId,configurationHash:packet.context.configurationHash,scopeHash:packet.context.scopeHash,
  artifacts:Object.keys(packet.artifacts).length,iamDocuments:qualification.iamDocuments,awsCalls:0,awsWrites:0};
console.log(JSON.stringify(result,null,2));
const mutation=['publish-validator-image','publish-finalizer-zip','materialize'].includes(command)||!!deployment||!!adaptive;
if(mutation&&packet.schemaVersion==='research-fast-path.qualified-e2e-packet.3')
 assert(packet.adaptive?.workerAssemblyEvidence,'qualified mutations require pinned DP assembly evidence');
if(mutation)assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetSha256,'exact user-approved packet hash required before mutation');
if(command==='materialize'||command==='reconcile-materialization'){
  assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account,'deployment account differs from qualified context');
  const executable=process.execPath,tsx=resolve(root,'infra/node_modules/tsx/dist/cli.mjs'),runner=resolve(root,'infra/scripts/run-research-fast-path-qualified-materialization.ts');
  execFileSync(executable,[tsx,runner,command==='materialize'?'publish':'reconcile',packetRelative],{cwd:root,encoding:'utf8',windowsHide:true,timeout:60*60*1000,maxBuffer:64e6,stdio:'inherit',env:{...process.env,RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:packetSha256}});process.exit(0);
}
if(command==='publish-validator-image'||command==='reconcile-validator-image'){
  assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account,'deployment account differs from qualified context');
  const manifest=validatorImageManifest as {imageDigest:string;localTag:string;remoteTag:string;published:boolean};
  assert.equal(manifest.imageDigest,packet.context.runtime.validatorImage.digest);assert.equal(manifest.published,false);assert.match(manifest.localTag,/^[A-Za-z0-9._/-]+:[A-Za-z0-9._-]+$/);assert.match(manifest.remoteTag,/^[A-Za-z0-9._-]+$/);
  const directory=resolve(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'validator-image');mkdirSync(directory,{recursive:true});
  const intentPath=join(directory,'publish-intent.json'),ackPath=join(directory,'publish-ack.json'),writeOnce=(path:string,value:unknown)=>{assert(!existsSync(path),`record already exists: ${path}`);const fd=openSync(path,'wx',0o600);try{writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}};
  const registry=`${packet.context.account}.dkr.ecr.us-east-1.amazonaws.com`,repository='adaptive-rho-dev-workers',remote=`${registry}/${repository}:${manifest.remoteTag}`;
  const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
  const readback=()=>cli(['ecr','describe-images','--repository-name',repository,'--image-ids',`imageTag=${manifest.remoteTag}`]).imageDetails?.[0];
  if(command==='reconcile-validator-image'){
    assert(existsSync(intentPath),'publication intent absent');if(existsSync(ackPath)){console.log(readFileSync(ackPath,'utf8'));process.exit(0);}
    const found=readback();assert.equal(found?.imageDigest,manifest.imageDigest,'remote image does not match pending publication');writeOnce(ackPath,{schemaVersion:'research-fast-path.validator-image-publication.1',packetSha256,imageDigest:manifest.imageDigest,remote,imageManifestSha256:packet.artifacts.validatorImageManifest.sha256,reconciled:true,at:new Date().toISOString()});console.log(JSON.stringify({status:'PASS_RECONCILED',imageDigest:manifest.imageDigest,awsWrites:0}));process.exit(0);
  }
  assert(!existsSync(intentPath)&&!existsSync(ackPath),'publication already attempted; use read-only reconciliation');
  const local=JSON.parse(execFileSync('docker',['image','inspect',manifest.localTag],{encoding:'utf8',windowsHide:true,maxBuffer:8e6}))[0];assert.equal(local.Id,manifest.imageDigest);assert.equal(local.Os,'linux');assert.equal(local.Architecture,'amd64');
  writeOnce(intentPath,{schemaVersion:'research-fast-path.validator-image-publication-intent.1',packetSha256,imageDigest:manifest.imageDigest,remote,imageManifestSha256:packet.artifacts.validatorImageManifest.sha256,at:new Date().toISOString()});
  const password=execFileSync('aws',['ecr','get-login-password','--profile','adaptive-rho-deploy','--region','us-east-1'],{encoding:'utf8',windowsHide:true,timeout:120000,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});execFileSync('docker',['login','--username','AWS','--password-stdin',registry],{input:password,encoding:'utf8',windowsHide:true,timeout:120000,stdio:['pipe','ignore','pipe']});execFileSync('docker',['tag',manifest.localTag,remote],{windowsHide:true});execFileSync('docker',['push',remote],{encoding:'utf8',windowsHide:true,timeout:600000,maxBuffer:64e6,stdio:['ignore','pipe','pipe']});
  const found=readback();assert.equal(found?.imageDigest,manifest.imageDigest);writeOnce(ackPath,{schemaVersion:'research-fast-path.validator-image-publication.1',packetSha256,imageDigest:manifest.imageDigest,remote,imageManifestSha256:packet.artifacts.validatorImageManifest.sha256,reconciled:false,at:new Date().toISOString()});console.log(JSON.stringify({status:'PASS',imageDigest:manifest.imageDigest,awsWrites:1}));process.exit(0);
}
if(command==='publish-finalizer-zip'||command==='reconcile-finalizer-zip'){
  assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account,'deployment account differs from qualified context');
  const executable=process.execPath,tsx=resolve(root,'infra/node_modules/tsx/dist/cli.mjs'),runner=resolve(root,'infra/scripts/run-research-fast-path-qualified-finalizer-zip.ts');
  execFileSync(executable,[tsx,runner,command==='publish-finalizer-zip'?'publish':'reconcile',packetRelative],{cwd:root,encoding:'utf8',windowsHide:true,timeout:10*60*1000,maxBuffer:32e6,stdio:'inherit',env:{...process.env,RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:packetSha256}});process.exit(0);
}
if(deployment){
  assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account,'deployment account differs from qualified context');
  const executable=process.execPath,tsx=resolve(root,'infra/node_modules/tsx/dist/cli.mjs'),runner=resolve(root,'infra/scripts/run-research-fast-path-step5-deployment-stage.ts');
  execFileSync(executable,[tsx,runner,deployment[1],deployment[2]],{cwd:resolve(root,'infra'),encoding:'utf8',windowsHide:true,timeout:60*60*1000,maxBuffer:64e6,stdio:'inherit',env:{...process.env,RESEARCH_FAST_PATH_QUALIFIED_PACKET:executionPacketRelative,RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:packetSha256}});
}
if(adaptive){
  assert.equal(packet.schemaVersion,'research-fast-path.qualified-e2e-packet.3','adaptive operation requires target-host-evidence packet v3');
  assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,packet.context.account,'deployment account differs from qualified context');
  const executable=process.execPath,tsx=resolve(root,'infra/node_modules/tsx/dist/cli.mjs'),runner=resolve(root,'infra/scripts/run-research-fast-path-qualified-adaptive-binding.ts');
  execFileSync(executable,[tsx,runner,`adaptive-${adaptive[1]}`,adaptive[2],executionPacketRelative],{cwd:resolve(root,'infra'),encoding:'utf8',windowsHide:true,timeout:60*60*1000,maxBuffer:64e6,stdio:'inherit',env:{...process.env,RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:packetSha256}});
}

