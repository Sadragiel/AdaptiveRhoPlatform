import assert from 'node:assert/strict';
import test from 'node:test';
import {assertResearchFastPathTemplateQuota,retainedScientificVersionFunctionName} from '../lib/research-fast-path-template-quota.js';

const template=(count:number)=>({Resources:Object.fromEntries(Array.from({length:count},(_,i)=>[`Resource${i}`,{}]))});

test('projected CloudFormation quota permits 500 resources and rejects the failed 503-resource stage',()=>{
 assert.equal(assertResearchFastPathTemplateQuota(template(499),1),500);
 assert.equal(assertResearchFastPathTemplateQuota(template(500)),500);
 assert.throws(()=>assertResearchFastPathTemplateQuota(template(500),3),/503 resources; maximum is 500/);
 assert.throws(()=>assertResearchFastPathTemplateQuota(template(500),1),/501 resources; maximum is 500/);
});

test('Retain-only compaction binds campaign scientific versions to the same Lambda family',()=>{
 for(const family of ['Validator','Finalizer','Controller','Observer','Dispatcher']){
  assert.equal(retainedScientificVersionFunctionName('ScientificV2Campaign'+family+'Versionabcdef12'),
   'adaptive-rho-dev-scientific-'+family.toLowerCase());
 }
 for(const unrelated of ['ScientificV2RenewalObserverVersionabc','AdaptiveControllerCampaignVersionabc','ScientificV2CampaignObserverVersion']){
  assert.throws(()=>retainedScientificVersionFunctionName(unrelated),/unsupported retained Lambda version family/);
 }
});
