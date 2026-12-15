/** Build a local immutable, non-authorizing packet from one qualified
 * materialization. All executable artifact paths are content addressed. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {parseResearchFastPathQualifiedPacket,resolveAdaptivePlatformImageDigest} from '../lib/research-fast-path-qualified-packet.js';
import {campaignOperatorLedgerMonth} from '../lib/research-fast-path-step5-runtime-iam-repair.js';
import {adaptiveDpAssemblyHash} from '../lib/adaptive-dp-iam.js';
import {adoptQualifiedAdaptiveWorkerRevision} from '../lib/research-fast-path-adaptive-binding.js';

const [materializationRelative,imageRelative,finalizerZipRelative,sourceEvidenceRelative,outRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..'),relative=(value:string)=>{assert(value&&!value.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(value));const path=resolve(root,value);assert(path.startsWith(root+sep));return path;};
const materialization=relative(materializationRelative),image=relative(imageRelative),finalizerZip=relative(finalizerZipRelative),evidence=relative(sourceEvidenceRelative),out=relative(outRelative);
assert(!existsSync(out));mkdirSync(dirname(out),{recursive:true});
const bytes=(path:string)=>readFileSync(path),sha=(body:Uint8Array)=>'sha256:'+createHash('sha256').update(body).digest('hex');
const json=(path:string)=>JSON.parse(bytes(path).toString('utf8'));
const ref=(name:string)=>{const path=resolve(materialization,name),body=bytes(path);return{path:path.substring(root.length+1).replaceAll('\\','/'),sha256:sha(body)};};
const context=json(resolve(materialization,'campaign-context.json')),manifest=json(resolve(materialization,'manifest.json'));
const capsuleRelative=process.env.RESEARCH_FAST_PATH_ADAPTIVE_SOURCE_CAPSULE??'',adaptive=!!capsuleRelative;
const ledgerMonth=adaptive?campaignOperatorLedgerMonth(json(resolve(materialization,'iam-identity-matrix.json')).operator):undefined;
if(adaptive){
 if(manifest.ledgerMonth!==undefined)assert.equal(ledgerMonth,manifest.ledgerMonth,'ledger month differs from materialized policy');
 assert.equal(ledgerMonth,new Date().toISOString().slice(0,7),'ledger month is no longer current; rematerialize campaign scope');
}
let capsule:any,adaptiveFields:any={};if(adaptive){const capsulePath=relative(capsuleRelative);capsule=json(capsulePath);const envelope=JSON.parse(capsule.envelope);
 assert.equal(envelope.schemaVersion,'14B.adaptive-launch-envelope.1');adaptiveFields={adaptiveSourceCapsule:{path:capsulePath.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(capsulePath))}};}
const targetHostCodeHash=process.env.RESEARCH_FAST_PATH_ADAPTIVE_HOST_CODE_HASH??'',targetHostRuntimeManifestHash=process.env.RESEARCH_FAST_PATH_ADAPTIVE_HOST_RUNTIME_MANIFEST_HASH??'';
const targetWatchdogImageDigest=process.env.RESEARCH_FAST_PATH_ADAPTIVE_WATCHDOG_IMAGE_DIGEST??'';
const workerRenewalRelative=process.env.RESEARCH_FAST_PATH_ADAPTIVE_WORKER_RENEWAL??'';
const workerAssemblyRelative=process.env.RESEARCH_FAST_PATH_ADAPTIVE_WORKER_ASSEMBLY_EVIDENCE??'';
const cycleCostReviewRelative=process.env.RESEARCH_FAST_PATH_CYCLE_COST_REVIEW??'';
let workerRenewal:{path:string;sha256:string}|undefined;
if(workerRenewalRelative){
 assert(adaptive,'worker renewal requires an adaptive packet');
 const path=relative(workerRenewalRelative);
 workerRenewal={path:path.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(path))};
}
const workerAssemblyEvidence=workerAssemblyRelative?(()=>{
 assert(adaptive,'worker assembly evidence requires an adaptive packet');
 const path=relative(workerAssemblyRelative),source=JSON.parse(capsule.envelope).profile,
  runtime=workerRenewal?adoptQualifiedAdaptiveWorkerRevision(source,JSON.parse(
   bytes(relative(workerRenewal.path)).toString('utf8').replaceAll('<ACCOUNT_ID>',context.account))).runtime:source.runtime;
 adaptiveDpAssemblyHash(json(path),runtime);
 return {path:path.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(path))};
})():undefined;
if(adaptive){assert.match(targetHostCodeHash,/^sha256:[a-f0-9]{64}$/,'exact target adaptive host code hash required');assert.match(targetHostRuntimeManifestHash,/^sha256:[a-f0-9]{64}$/,'exact target adaptive host runtime manifest hash required');assert.match(targetWatchdogImageDigest,/^sha256:[a-f0-9]{64}$/,'exact target watchdog image digest required');}
const packet={schemaVersion:adaptive?'research-fast-path.qualified-e2e-packet.3':'research-fast-path.qualified-e2e-packet.1',context,contextSha256:manifest.contextSha256,
 artifacts:{launchPlan:ref('launch-plan.json'),validatorScope:ref('validator-scope.json'),validatorImageManifest:{path:image.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(image))},finalizerZip:{path:finalizerZip.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(finalizerZip))},routing:ref('routing.json'),iamMatrix:ref('iam-identity-matrix.json'),...adaptiveFields},
 workflowInput:{experiment_id:context.campaignId,configuration_hash:context.configurationHash},execution:{runner:'infra/scripts/run-research-fast-path-qualified-e2e.ts',phases:adaptive?['materialize','adaptive-core','adaptive-launch','validator','finalizer','companion','registered-hosts','remaining-workflows','parent','routing','operator','verify']:['materialize','validator','finalizer','companion','registered-hosts','remaining-workflows','parent','routing','operator','verify'],ecrPublicationsMaximum:1,finalizerZipPublicationsMaximum:1,cloudFormationWritesMaximum:adaptive?24:18,operatorMutationsMaximum:4,routingMutationsMaximum:1,parentWorkflowStarts:1,automaticRetries:false},
 sourceReceipt:{campaignId:manifest.sourceCampaign,evidenceSha256:sha(bytes(evidence)),routing:{path:evidence.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(evidence))},operatorPacket:{path:join(dirname(evidence),'packet.redacted.json').substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(join(dirname(evidence),'packet.redacted.json')))}}};
if(adaptive)Object.assign(packet,{adaptive:{sourceParentCampaign:JSON.parse(capsule.envelope).profile.parentCampaign,sourceAdaptiveCampaign:JSON.parse(capsule.envelope).profile.adaptiveCampaign,targetAdaptiveCampaign:context.adaptiveCampaignId,platformImageDigest:resolveAdaptivePlatformImageDigest(JSON.parse(capsule.envelope).producerImageDigest,process.env.RESEARCH_FAST_PATH_ADAPTIVE_PLATFORM_IMAGE_DIGEST),watchdogImageDigest:targetWatchdogImageDigest,month:ledgerMonth,hostCodeHash:targetHostCodeHash,hostRuntimeManifestHash:targetHostRuntimeManifestHash,...(workerRenewal?{workerRenewal}:{})}});
if(workerAssemblyEvidence)(packet as any).adaptive.workerAssemblyEvidence=workerAssemblyEvidence;
if(cycleCostReviewRelative){
 assert(adaptive,'reviewed cycle costs require an adaptive packet');
 const path=relative(cycleCostReviewRelative),review=json(path);
 assert.equal(review.campaignId,context.campaignId);assert.equal(review.month,ledgerMonth);
 (packet as any).adaptive.cycleCostReview={path:path.substring(root.length+1).replaceAll('\\','/'),sha256:sha(bytes(path))};
}
parseResearchFastPathQualifiedPacket(packet);const body=Buffer.from(JSON.stringify(packet,null,2)+'\n');writeFileSync(out,body,{flag:'wx'});
console.log(JSON.stringify({status:'PASS',packetSha256:sha(body),campaignId:context.campaignId,output:out,awsCalls:0,awsWrites:0},null,2));
