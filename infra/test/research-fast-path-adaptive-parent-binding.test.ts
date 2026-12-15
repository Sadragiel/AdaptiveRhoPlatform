import assert from 'node:assert/strict';
import test from 'node:test';
import {adaptiveParentRegistrationIdentityFromOperatorBudget,assertAdaptiveParentRegistrationBinding,
 researchFastPathQualifiedRateIdV2} from '../lib/research-fast-path-adaptive-parent-binding.js';

const budget=()=>({
 envelope:{version:'14B.campaign.2',maxTaskStarts:8},
 rates:{id:researchFastPathQualifiedRateIdV2,validUntilEpochSeconds:2000,cpuMicroUsdPerSecond:12},
 launch:{campaignId:'v2-adaptive-e2e-20261111220000',configurationHash:'sha256:'+'1'.repeat(64),deadline:1900},
});

test('adaptive capsule and operator registration share one exact identity',()=>{
 const b=budget(),parentRegistrationIdentityHash=adaptiveParentRegistrationIdentityFromOperatorBudget(b);
 assert.doesNotThrow(()=>assertAdaptiveParentRegistrationBinding(b,{parentRegistrationIdentityHash}));
});

test('historical or mixed rate identity is rejected before an AWS write',()=>{
 const b=budget(),expected=adaptiveParentRegistrationIdentityFromOperatorBudget(b);
 b.rates.id='aws-public-technical-e2e-20261109-adaptive-binding';
 assert.throws(()=>adaptiveParentRegistrationIdentityFromOperatorBudget(b));
 assert.throws(()=>assertAdaptiveParentRegistrationBinding({...budget(),rates:{...budget().rates,validUntilEpochSeconds:2001}},
  {parentRegistrationIdentityHash:expected}));
});
