import assert from 'node:assert/strict';
import {adaptiveParentRegistrationIdentityHash} from './adaptive-launch-coordinator.js';

/** One rate identity for both the scientific operator registration and the
 * campaign-bound adaptive launch capsule. Keeping this in a shared module
 * prevents the two independently materialized documents from drifting. */
export const researchFastPathQualifiedRateIdV2='aws-public-technical-e2e-20261108-qualified';

export function adaptiveParentRegistrationIdentityFromOperatorBudget(budget:any){
 const launch=budget?.launch;
 assert.match(launch?.campaignId??'',/^v2-adaptive-e2e-[0-9]{14}$/);
 assert.match(launch?.configurationHash??'',/^sha256:[a-f0-9]{64}$/);
 assert(Number.isSafeInteger(launch?.deadline));
 assert.equal(budget?.rates?.id,researchFastPathQualifiedRateIdV2,'qualified operator rate identity changed');
 return adaptiveParentRegistrationIdentityHash({campaignId:launch.campaignId,
  configurationHash:launch.configurationHash,envelope:budget.envelope,rates:budget.rates,deadline:launch.deadline});
}

export function assertAdaptiveParentRegistrationBinding(budget:any,envelope:any){
 assert.equal(envelope?.parentRegistrationIdentityHash,
  adaptiveParentRegistrationIdentityFromOperatorBudget(budget),
  'adaptive capsule parent registration identity differs from operator registration');
}
