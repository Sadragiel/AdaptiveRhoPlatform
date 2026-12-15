import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {allocateValidatorBudgetV2} from './scientific-validator-budget-v2.js';
import {allocateObserverBudgetV2} from './scientific-observer-budget-v2.js';
import {priceLaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import {createCampaignV2} from './scientific-campaign-v2.js';

export interface FundedScientificWindowRowsV2 {campaign:any;admission:any;validator:any;observer:any;launch:any;routing:any;}
export interface FundedScientificWindowTargetV2 {windowStart:number;deadline:number;rateExpiry:number;}
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const clone=<T>(value:T):T=>structuredClone(value);
const exactKeys=(value:any,keys:string[])=>assert.equal(Object.keys(value).sort().join(','),keys.sort().join(','));

/** Pure, fail-closed materializer for renewing an already registered and funded
 * technical campaign before its first workflow start. It never touches the
 * monthly ledger and never changes reserved amounts, identities or IAM scope. */
export function planFundedScientificWindowRenewalV2(rows:FundedScientificWindowRowsV2,target:FundedScientificWindowTargetV2){
 const {windowStart,deadline,rateExpiry}=target;
 for(const n of [windowStart,deadline,rateExpiry])assert(Number.isSafeInteger(n)&&n>0,'invalid renewed window');
 assert.equal(deadline-windowStart,3600,'runtime window must be exactly 3600 seconds');
 assert.equal(rateExpiry-deadline,3600,'rate expiry must retain the reviewed one-hour tail');
 const campaign=clone(rows.campaign),admission=clone(rows.admission),validator=clone(rows.validator),observer=clone(rows.observer),launch=clone(rows.launch),routing=clone(rows.routing);
 exactKeys(campaign,['pk','sk','version','canonical','digest','revision']);
 assert.equal(campaign.version,'14B.campaign-store.2');assert.equal(campaign.sk,'STATE');
 assert(Number.isSafeInteger(campaign.revision)&&campaign.revision>=0);
 assert.equal(hash(JSON.parse(campaign.canonical)),campaign.digest,'campaign digest mismatch');
 const campaignDocument=JSON.parse(campaign.canonical),registration=campaignDocument.registration,state=campaignDocument.state;
 assert.equal(campaign.pk,`SCIENTIFIC_CAMPAIGN#${registration.campaignId}`);
 assert.equal(state.campaignId,registration.campaignId);assert.equal(state.cancelled,false);assert.deepEqual(state.attempts,[]);
 assert.equal(state.deadline,registration.deadline);assert.equal(registration.rates.validUntilEpochSeconds,JSON.parse(launch.canonical).rateExpiry);
 assert.equal(admission.pk,`ADMISSION#${registration.campaignId}`);assert.equal(admission.sk,'STATE');assert.equal(admission.kind,'SCIENTIFIC_CAMPAIGN_V2');
 assert.equal(admission.registration_hash,hash(registration),'admission registration mismatch');
 assert.equal(validator.pk,`SCIENTIFIC_VALIDATOR_GRANT#${registration.campaignId}`);assert.equal(validator.sk,'VALIDATOR_GRANT');
 assert.equal(validator.configuration_hash,registration.configurationHash);assert.equal(validator.funded,true);assert.equal(validator.cancelled,false);assert.equal(validator.deadline,state.deadline);
 assert.equal(observer.pk,`SCIENTIFIC_OBSERVER_GRANT#${registration.campaignId}`);assert.equal(observer.sk,'OBSERVER_GRANT');
 assert.equal(observer.configuration_hash,registration.configurationHash);assert.equal(observer.funded,true);assert.equal(observer.cancelled,false);assert.equal(observer.deadline,state.deadline);
 assert.equal(observer.validator_grant_hash,validator.grant_hash);
 assert.equal(launch.pk,`SCIENTIFIC_LAUNCH_GRANT#${registration.campaignId}`);assert.equal(launch.sk,'LAUNCH_GRANT');assert.equal(launch.funded,true);assert.equal(launch.cancelled,false);
 const launchPlan=JSON.parse(launch.canonical);assert.equal(launch.digest,hash(launchPlan));assert.equal(launchPlan.campaignId,registration.campaignId);assert.equal(launchPlan.configurationHash,registration.configurationHash);
 assert.equal(launchPlan.deadline,state.deadline);assert.equal(launchPlan.rateExpiry,registration.rates.validUntilEpochSeconds);assert.equal(launch.observer_hash,observer.plan_hash);
 assert.equal(routing.pk,`SCIENTIFIC_UPSTREAM_RUNTIME#${registration.campaignId}`);assert.equal(routing.sk,'BINDING');assert.equal(routing.state,'SEALED');
 const binding=JSON.parse(routing.canonical);assert.equal(routing.digest,hash(binding));assert.equal(binding.launch.campaignId,registration.campaignId);assert.equal(binding.launch.configurationHash,registration.configurationHash);
 assert.equal(binding.launch.deadline,state.deadline);assert.equal(binding.launch.rateExpiry,registration.rates.validUntilEpochSeconds);

 const nextRegistration=clone(registration);nextRegistration.deadline=deadline;nextRegistration.rates.validUntilEpochSeconds=rateExpiry;
 const recomputed=createCampaignV2(registration.campaignId,nextRegistration.envelope,nextRegistration.rates,nextRegistration.registeredAt,deadline);
 assert.equal(recomputed.reservedMicroUsd,state.reservedMicroUsd,'window renewal must not change the campaign reservation');
 const nextState=clone(state);nextState.deadline=deadline;nextState.envelopeHash=recomputed.envelopeHash;
 const nextCampaignCanonical=JSON.stringify({registration:nextRegistration,state:nextState});
 const nextCampaign={...campaign,canonical:nextCampaignCanonical,digest:contentHash(Buffer.from(nextCampaignCanonical)),revision:campaign.revision+1};
 const nextAdmission={...admission,registration_hash:hash(nextRegistration)};
 const nextValidatorPlan={...clone(validator.plan),rateValidUntil:rateExpiry};
 const nextValidatorAllocation=allocateValidatorBudgetV2(nextValidatorPlan,nextRegistration.envelope.overheadMicroUsd,deadline);
 assert.equal(nextValidatorAllocation.allocatedMicroUsd,validator.allocation.allocatedMicroUsd);assert.equal(nextValidatorAllocation.finalizerAllocatedMicroUsd,validator.allocation.finalizerAllocatedMicroUsd);
 const nextValidatorHash=hash([registration.campaignId,registration.configurationHash,nextValidatorAllocation.planHash]);
 const nextValidator={...validator,deadline,plan:nextValidatorPlan,allocation:nextValidatorAllocation,grant_hash:nextValidatorHash};
 // Use the canonical launch-plan field order rather than the order returned by
 // DynamoDB's document map. Existing verification intentionally hashes the
 // exact JSON encoding of this reviewed plan.
 assert.deepEqual(observer.plan,launchPlan.observerPlan,'observer/launch plan mismatch');
 const nextObserverPlan={...clone(launchPlan.observerPlan),rateValidUntil:rateExpiry};
 const nextObserverAllocation=allocateObserverBudgetV2(nextObserverPlan,observer.available_micro_usd,deadline);
 assert.equal(nextObserverAllocation.reservedMicroUsd,observer.reserved_micro_usd);
 const nextObserver={...observer,deadline,plan:nextObserverPlan,allocation:nextObserverAllocation,plan_hash:nextObserverAllocation.planHash,validator_grant_hash:nextValidatorHash};
 const nextLaunchPlan={...launchPlan,deadline,rateExpiry,observerPlan:{...clone(launchPlan.observerPlan),rateValidUntil:rateExpiry}};
 const nextLaunchAllocation=priceLaunchAdmissionV2(nextLaunchPlan);assert.equal(nextLaunchAllocation.reservedMicroUsd,launch.reserved_micro_usd);
 const nextLaunch={...launch,canonical:nextLaunchAllocation.canonical,digest:nextLaunchAllocation.digest,observer_hash:nextObserverAllocation.planHash};
 const nextBinding=clone(binding);nextBinding.launch.deadline=deadline;nextBinding.launch.rateExpiry=rateExpiry;nextBinding.launch.observerPlan.rateValidUntil=rateExpiry;nextBinding.dispatcher.observer.observerPlan.rateValidUntil=rateExpiry;
 const nextRoutingCanonical=JSON.stringify(nextBinding),nextRouting={...routing,canonical:nextRoutingCanonical,digest:contentHash(Buffer.from(nextRoutingCanonical))};
 const unchanged={campaignId:registration.campaignId,configurationHash:registration.configurationHash,reservedMicroUsd:state.reservedMicroUsd,validatorReservedMicroUsd:nextValidatorAllocation.allocatedMicroUsd,observerReservedMicroUsd:nextObserverAllocation.reservedMicroUsd,launchReservedMicroUsd:nextLaunchAllocation.reservedMicroUsd};
 return{before:{campaign,admission,validator,observer,launch,routing},after:{campaign:nextCampaign,admission:nextAdmission,validator:nextValidator,observer:nextObserver,launch:nextLaunch,routing:nextRouting},target,unchanged};
}
