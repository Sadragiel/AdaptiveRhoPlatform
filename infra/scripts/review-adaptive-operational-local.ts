/** Saved evidence only. Emits an integration/dependency audit, never a runnable
 * template, financial approval, publication receipt or AWS mutation. */
import assert from 'node:assert/strict';import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {adaptiveHostReleasePin as pin} from '../lib/adaptive-host-release.js';
import {prepareAdaptiveUpstreamRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),
 read=(path:string)=>JSON.parse(readFileSync(join(art,path),'utf8')),
 release='adaptive-retained-host-release-20260917',proof=read(release+'/verified.json'),execution=read(release+'/template.redacted.json'),
 control=read('adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0/ControlPlane-template.json');
assert.equal(process.argv.length,2);assert(proof.allExistingResourceIdsPreserved&&proof.oldAliasAndTaskPreserved&&proof.readback.allConcurrencyZero);
assert.equal(proof.launchAuthorized,false);assert.equal(Object.keys(execution.Resources).length,130);assert.equal(Object.keys(control.Resources).length,97);
assert.equal(proof.readback.producerImageDigest,pin.platform);
const qa=read(pin.folder+'/verification-1789598276959/verification.json');assert.equal(qa.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');
for(const[file,digest]of Object.entries(qa.sourcePins))assert.equal(contentHash(readFileSync(join(root,file))),digest,'frozen host source changed: '+file);
const deployedGrant=JSON.parse(execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS),
 oldParent=deployedGrant.campaignId,newParent=proof.readback.profile.parentCampaign;
assert.notEqual(oldParent,newParent);
const occurrences:Record<string,string[]>={};
for(const[label,t]of [['ExecutionPlane',execution],['ControlPlane',control]] as const)for(const[id,res]of Object.entries(t.Resources)){
 const paths:string[]=[];const walk=(v:any,path:string)=>{if(typeof v==='string'&&v.includes(oldParent))paths.push(path);
  else if(v&&typeof v==='object')for(const[k,x]of Object.entries(v))walk(x,path+'.'+k);};walk(res,id);
 if(paths.length)occurrences[label+'/'+id]=paths;
}
assert(Object.keys(occurrences).length>0);
const dir=join(art,'adaptive-operational-audit-'+randomUUID());mkdirSync(dir);
// Inputs contain no credentials or account identifiers. Zero-account profile
// normalization is ONLY for local schema checks, never a deployable profile.
const priorDir=join(art,'observer-repair-74484543a86f468d9a9264ac4884a266'),prior=JSON.parse(readFileSync(join(priorDir,'manifest.json'),'utf8')),
 oldPlan=JSON.parse(readFileSync(join(priorDir,'publication/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000')),
 profileRaw=JSON.stringify(proof.readback.profile).replaceAll('<ACCOUNT_ID>','000000000000'),
 prepared=prepareAdaptiveUpstreamRenewalV2(readFileSync(join(priorDir,'validator-package/validator-scope.json')),prior.scopeHash,oldPlan,
  prior.settings.map((s:any)=>({stage:s.stage,file:basename(s.file),body:readFileSync(join(priorDir,s.file))})),profileRaw,contentHash(Buffer.from(profileRaw)));
assert.equal(prepared.configurationHash,deployedGrant.configurationHash);assert.equal(prepared.campaign,newParent);
const technical=JSON.parse(readFileSync(join(root,'configs/adaptive-technical-envelope.json'),'utf8'));
assert.equal(technical.approvedFor,'local-preparation-only');assert.equal(technical.sourceConfigurationHash,prepared.configurationHash);
mkdirSync(join(dir,'draft-settings'));
for(const s of prepared.settings)writeFileSync(join(dir,'draft-settings',s.file),s.body,{flag:'wx'});
writeFileSync(join(dir,'draft-validator-scope.json'),prepared.scopeBytes,{flag:'wx'});
const report={schemaVersion:'14B.adaptive-operational-audit.1',createdAt:new Date().toISOString(),awsCalls:0,deployable:false,
 authority:'LOCAL_ONLY_NO_AWS_WRITES',savedReadbackAt:proof.at,observedHostVersions:proof.readback.versions,
 frozenHostSourcesUnchanged:true,existingResources:{execution:130,control:97},
 upstream:{oldParent,newParent,oldConfigurationHash:deployedGrant.configurationHash,oldGrantDeadline:deployedGrant.deadline,
  oldParentMustNotBeReused:true,resourcesStillBoundToOldParent:occurrences,
  warning:'New adaptive hosts do not renew the existing generation/evaluation/training/selection launch path. Its settings, launch plan, validator scope, host configs and scoped policies must be bound to the new parent before a full pipeline launch.'},
 draftInputs:{scientificSettingsApprovedForLocalPreparation:true,technicalEnvelopeHash:contentHash(readFileSync(join(root,'configs/adaptive-technical-envelope.json'))),settingsIdentityOnly:true,sourceScopeHash:prior.scopeHash,scopeHash:prepared.scopeHash,
  file:'draft-validator-scope.json',settings:prepared.settings.map(({body,...s})=>({...s,file:'draft-settings/'+s.file,version_id:null})),
  configurationHash:prepared.configurationHash,oldPlanNotReused:true,launchPlan:null,deadline:null,financialEvidence:null,
  note:'All seven contracts retained for validator compatibility; proposed adaptive parent graph will run only four legacy upstream stages, not legacy execution/reduction tasks.'},
 sequence:[
  {id:'technical-envelope',effect:'NONE',requires:['new financial evidence and rate pins','campaign window chosen near actual deployment'],status:'LOCAL_PARAMETERS_APPROVED_FRESH_FULL_COST_STILL_REQUIRED'},
  {id:'upstream-renewal',effect:'PROPOSED_PUBLICATIONS_AND_DEPLOYMENTS',requires:['fresh current baseline','new parent settings/scope/plan receipts','observed versions; no old-version+1 assumptions','write-once routing record is not a grant'],status:'ACYCLIC_DEPLOYMENT_IAM_REGISTRATION_AND_ACTIVATION_BUILDERS_TESTED_LOCALLY'},
  {id:'controller-binding',effect:'PROPOSED_ADD_3',requires:['observed host versions','static reviewed technical envelope'],status:'LOCAL_BUILDER_TESTED'},
  {id:'launch-binding',effect:'PROPOSED_ADD_4',requires:['controller qualified-version readback','verified immutable launch capsule'],status:'LOCAL_BUILDER_TESTED'},
  {id:'operational-cutover',effect:'PROPOSED_RUNTIME_IAM_ALIAS_CONCURRENCY_SCHEDULE_PARENT',requires:['upstream and binding readback','full watchdog legacy-policy continuity','one schedule','alarm continuity','scoped runtime rights and operator stop capability','explicit scheduled watchdog activation approval'],status:'BOTH_STACK_LOCAL_COMPOSERS_TESTED_NO_CLOUD_GATE_OR_ACTIVATION'},
  {id:'bounded-adaptive-acceptance',effect:'FUND_AND_RUN_ONCE_ONLY_IF_SEPARATELY_APPROVED',requires:['fresh financial and idle gates','full cutover readback','approved single-run protocol'],status:'NOT_AUTHORIZED'}],
 currentBuilders:['adaptive-controller-deployment.ts','adaptive-operational-binding.ts','adaptive-operational-iam.ts','adaptive-parent-cutover.ts','adaptive-execution-cutover.ts',
  'scientific-upstream-registry-v2.ts','scientific-upstream-host-v2.ts','scientific-upstream-deployment-v2.ts','scientific-upstream-policies-v2.ts','scientific-upstream-cutover-v2.ts','scientific-upstream-registration-v2.ts','scientific-campaign-renewal-v2.ts/prepareAdaptiveUpstreamRenewalV2'],
 sources:Object.fromEntries(['infra/lib/adaptive-controller-deployment.ts','infra/lib/adaptive-operational-binding.ts','infra/lib/adaptive-operational-iam.ts',
  'infra/lib/adaptive-parent-cutover.ts','infra/lib/scientific-campaign-renewal-v2.ts','infra/scripts/review-adaptive-operational-local.ts',
  'infra/lib/adaptive-execution-cutover.ts','infra/lib/scientific-upstream-registry-v2.ts','infra/lib/scientific-upstream-host-v2.ts','infra/lib/scientific-upstream-deployment-v2.ts',
  'infra/lib/scientific-upstream-policies-v2.ts','infra/lib/scientific-upstream-cutover-v2.ts','infra/lib/scientific-upstream-registration-v2.ts'].map(f=>[f,contentHash(readFileSync(join(root,f)))])),
 launchAuthorized:false,activationAuthorized:false,fullStep14BComplete:false};
writeFileSync(join(dir,'audit.json'),JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify({dir,oldParent,newParent,oldBoundResources:Object.keys(occurrences).length,awsCalls:0,deployable:false,frozenHostSourcesUnchanged:true}));
