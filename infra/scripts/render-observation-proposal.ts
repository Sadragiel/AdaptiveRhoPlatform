/** Offline draft only. Dummy account is a rendering fixture, never AWS target. */
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {scientificObservationResourcesV2} from '../lib/scientific-observation-resources-v2.js';
import {allocateObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
const root=resolve(__dirname,'../..'),read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
assert.equal(process.argv.length,2);
const p=read('docs/aws/step14b-observation-deployment-proposal.json'),scope=read(p.scope_source),receipt=read(p.artifact_source),account='000000000000';
assert.equal(p.status,'LOCAL_DRAFT_NOT_LAUNCH_READY');assert.equal(p.campaign_id,scope.campaign_id);assert.equal(p.configuration_hash,scope.configuration_hash);
const observerPlan={...p.observer_budget,functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:${p.planned_versions.observer}`,
 workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:${p.planned_versions.observer_workflow}`};
const pins={dispatcherArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:${p.planned_versions.dispatcher}`,
 observer:{account,campaignId:p.campaign_id,configurationHash:p.configuration_hash,scopeHash:scope.scope_hash,
 pin:{functionArn:scope.validator_arn_template.replace('<ACCOUNT_ID>',account),codeHash:scope.validator_code_hash},observerPlan,availableMicroUsd:p.observer_available_micro_usd}};
const code=(kind:string)=>{const item=receipt.objects.find((x:any)=>x.kind===kind);assert.equal(item.verified_by_exact_version_read,true);
 assert.equal(Buffer.from(item.checksum_sha256_base64,'base64').toString('hex'),item.sha256);
 return {bucket:receipt.bucket_template.replace('<ACCOUNT_ID>',account),key:item.key,versionId:item.version_id,sha256Base64:item.checksum_sha256_base64};};
const resources=scientificObservationResourcesV2({pins,observerCode:code('observer'),dispatcherCode:code('dispatcher')});
assert.equal(Object.keys(resources).length,11);
const budget=allocateObserverBudgetV2(observerPlan,p.observer_available_micro_usd,p.observer_budget.rateValidUntil);
const folder=join(root,'artifacts/step14b','observation-local-proposal-'+randomUUID());mkdirSync(folder);
const template={Metadata:{LocalDraftOnly:true,AccountIsFixture:true,LaunchAuthorized:false},Resources:resources};
const bytes=JSON.stringify(template,null,2);writeFileSync(join(folder,'fragment.json'),bytes,{flag:'wx'});
const result={localOnly:true,resourceCount:11,sha256:createHash('sha256').update(bytes).digest('hex'),
 observerReservedMicroUsd:budget.reservedMicroUsd,otherServicesFullyEstimated:false,rateValidUntil:new Date(p.observer_budget.rateValidUntil*1000).toISOString(),
 sourceReceipt:p.artifact_source};writeFileSync(join(folder,'review.json'),JSON.stringify(result,null,2),{flag:'wx'});
console.log(JSON.stringify({folder,...result}));
