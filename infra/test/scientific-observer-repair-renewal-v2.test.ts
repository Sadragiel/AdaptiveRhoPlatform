import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve,join,basename} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';import {prepareScientificCampaignRenewalV2,bindRenewedLaunchPlanV2} from '../lib/scientific-campaign-renewal-v2.js';import {renewScientificCampaignTemplatesV2} from '../lib/scientific-campaign-renewal-templates-v2.js';
const root=resolve(__dirname,'../..'),account='000000000000',oldDir='artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account)),hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v))),inc=(s:string)=>s.replace(/:([0-9]+)$/,(_,n)=>':'+(Number(n)+1));
function fixture(){
 let execution=read(oldDir+'/deployment-recovery/ExecutionPlane.redacted.json');const control=read(oldDir+'/deployment-recovery/ControlPlane.redacted.json'),oldPlan=read(oldDir+'/publication/launch-plan.redacted.json'),oldManifest=read(oldDir+'/manifest.json');
 const previous=JSON.parse(execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS);
 execution=JSON.parse(JSON.stringify(execution).replaceAll(previous.plan.sha256.slice(7),hash(oldPlan).slice(7)));
 const p=prepareScientificCampaignRenewalV2(readFileSync(join(root,oldDir,'validator-package/validator-scope.json')),oldManifest.scopeHash,oldPlan,oldManifest.settings.map((s:any)=>({stage:s.stage,file:basename(s.file),body:readFileSync(join(root,oldDir,s.file))})),'v2-74484543a86f468d9a9264ac4884a266');
 const plan=bindRenewedLaunchPlanV2(oldPlan,p,p.settings.map((s,n)=>({key:s.key,sha256:s.sha256,bytes:s.bytes,version_id:'SYNTHETIC-repair-'+n})));
 const old=JSON.parse(execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_CONTROLLER_PINS),now=Date.parse('2026-09-16T01:00:00Z')/1000;
 const grant={...old,campaignId:p.campaign,deadline:now+72000,controllerArn:inc(old.controllerArn),workflowArn:inc(old.workflowArn),plan:{key:`scientific-v2/launch-plans/${p.campaign}/${hash(plan).slice(7)}.json`,sha256:hash(plan),bytes:Buffer.byteLength(JSON.stringify(plan)),version:'SYNTHETIC-repair-plan'},observerPlan:{...old.observerPlan,functionArn:inc(old.observerPlan.functionArn),workflowVersionArn:inc(old.observerPlan.workflowVersionArn)}};
 const code=(kind:string)=>{const r=read(oldDir+`/publication/${kind}-verified.json`);return {bucket:r.bucket,key:r.key,versionId:r.version_id,sha256Base64:Buffer.from(r.sha256.slice(7),'hex').toString('base64')};};
 return {execution,executionHash:hash(execution),control,controlHash:hash(control),oldPlan,plan,grant,now,scopeHash:p.scopeHash,validatorImageDigest:'sha256:'+'a'.repeat(64),observerCode:code('observer'),dispatcherCode:code('launching-dispatcher'),repairObserverPayload:true};
}
test('second renewal preserves all published versions and tasks while repairing only approved polling logic',()=>{
 const i=fixture(),r=renewScientificCampaignTemplatesV2(i);assert.equal(r.added.length,5);assert.equal(Object.keys(r.execution.Resources).length,107);
 for(const [id,v]of Object.entries(i.execution.Resources) as any[]){assert(r.execution.Resources[id]);if(['AWS::Lambda::Version','AWS::ECS::TaskDefinition','AWS::Logs::LogGroup'].includes(v.Type))assert.deepEqual(r.execution.Resources[id],v,id);}
 for(const [kind,id]of Object.entries(r.versionIds)){assert.equal(id,`ScientificV2Renewal${kind}Version74484543a86f468d9a9264ac4884a266`);assert.equal(r.execution.Resources[id].DeletionPolicy,'Retain');assert.equal(i.execution.Resources[id],undefined);}
 const before=structuredClone(i.execution.Resources.ScientificV2ObserverWorkflow.Properties.Definition),after=r.execution.Resources.ScientificV2ObserverWorkflow.Properties.Definition;
 before.States.Observe.Arguments.Payload=after.States.Observe.Arguments.Payload;
 assert.deepEqual(JSON.parse(JSON.stringify(before).replaceAll('scientific-observer:2','scientific-observer:3').replaceAll('ExecutedVersion = \\"2\\"','ExecutedVersion = \\"3\\"')),after);
 assert.equal(r.plannedVersions.validator.split(':').at(-1),'3');assert.equal(r.plannedVersions.finalizer.split(':').at(-1),'4');assert.equal(r.plannedVersions.dispatcher.split(':').at(-1),'5');assert.equal(r.plannedVersions.controller.split(':').at(-1),'4');assert.equal(r.plannedVersions.observerWorkflow.split(':').at(-1),'3');
});
test('already frozen version IDs and absent explicit legacy repair are rejected',()=>{
 const i=fixture();i.execution.Resources.ScientificV2RenewalValidatorVersion74484543a86f468d9a9264ac4884a266={};i.executionHash=hash(i.execution);assert.throws(()=>renewScientificCampaignTemplatesV2(i),/already composed/);
 const j=fixture();j.repairObserverPayload=false;assert.throws(()=>renewScientificCampaignTemplatesV2(j),/explicit payload-repair/);
});
