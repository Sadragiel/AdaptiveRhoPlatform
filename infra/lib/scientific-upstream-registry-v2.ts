/** Opt-in immutable routing, not funding. A deployment-time profile contains
 * only already observed acyclic dependencies. The operator seals one binding
 * AFTER all three hosts/workflows have observed qualified versions. Runtime
 * roles have GetItem only on this partition. Existing grant checks still own
 * financial/admission authority; a valid routing row alone authorizes nothing. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseDispatcherPinsV2,type DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {parseControllerPinsV2} from './scientific-controller-host-v2.js';
import {scientificCompletionPinsV2,type ScientificCompletionPinsV2} from './scientific-completion-pins-v2.js';
import type {LaunchAdmissionV2} from './scientific-launch-admission-v2.js';
import type {ValidatorPinV2} from './scientific-validator-invocation-v2.js';
import {requireScientificPilotTimingV2,type ScientificPilotTimingBindingV2} from './scientific-pilot-timing-v2.js';
const encode=(v:unknown)=>JSON.stringify(v),digest=(s:string)=>contentHash(Buffer.from(s)),
 exact=(v:any,k:string[])=>{assert(v&&typeof v==='object'&&!Array.isArray(v));assert.deepEqual(Object.keys(v).sort(),[...k].sort());},
 bounded=(v:any,min:number,max:number)=>Number.isSafeInteger(v)&&v>=min&&v<=max,
 hash=(s:unknown)=>typeof s==='string'&&s.length===71&&/^sha256:[a-f0-9]{64}$/.test(s);
export type ScientificUpstreamProfileV2 = {
 account:string;campaignId:string;configurationHash:string;scopeHash:string;
 validator:ValidatorPinV2;completion:ScientificCompletionPinsV2;plan:LaunchAdmissionV2['plan'];
} & (
 {schemaVersion:'14B.scientific-upstream-profile.1';pilotTiming?:never} |
 {schemaVersion:'14B.scientific-upstream-profile.2';pilotTiming:ScientificPilotTimingBindingV2}
);
export const scientificUpstreamKinds=['controller','observer','dispatcher'] as const;
export type ScientificUpstreamKindV2=typeof scientificUpstreamKinds[number];
export const scientificUpstreamStages=['generation','evaluation','training','selection'] as const;
export function parseScientificUpstreamProfileV2(raw:string,pin:string):ScientificUpstreamProfileV2{
 assert(typeof raw==='string'&&Buffer.byteLength(raw)<=4096&&hash(pin)&&digest(raw)===pin);
 const p=JSON.parse(raw) as ScientificUpstreamProfileV2;assert.equal(encode(p),raw);
 const profileFields=['schemaVersion','account','campaignId','configurationHash','scopeHash','validator','completion','plan'];
 assert(p?.schemaVersion==='14B.scientific-upstream-profile.1'||p?.schemaVersion==='14B.scientific-upstream-profile.2');
 const commissioned=p.schemaVersion==='14B.scientific-upstream-profile.2';
 exact(p,commissioned?[...profileFields,'pilotTiming']:profileFields);
 assert(/^[0-9]{12}$/.test(p.account)&&p.account.length===12);
 assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.campaignId)&&!/[\r\n]/.test(p.campaignId));assert(hash(p.configurationHash)&&hash(p.scopeHash));
 exact(p.validator,['functionArn','codeHash']);assert(hash(p.validator.codeHash));
 assert(new RegExp(`^arn:aws:lambda:us-east-1:${p.account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]{0,8}$`).test(p.validator.functionArn)&&!/[\r\n]/.test(p.validator.functionArn));
 assert.deepEqual(scientificCompletionPinsV2(p.account,p.completion),p.completion);
 for(const arn of Object.values(p.completion))assert(typeof arn==='string'&&!/[\r\n]/.test(arn));
 exact(p.plan,['key','version','sha256','bytes']);assert(hash(p.plan.sha256));assert.equal(p.plan.key,`scientific-v2/launch-plans/${p.campaignId}/${p.plan.sha256.slice(7)}.json`);
 assert(typeof p.plan.version==='string'&&p.plan.version.length>0&&p.plan.version.length<=1024&&!['null','PENDING','UNPUBLISHED'].includes(p.plan.version)&&!/[\x00-\x1f\x7f]/.test(p.plan.version));
 assert(bounded(p.plan.bytes,2,262144));
 if (commissioned) {
  assert.equal(p.pilotTiming.version,'14B.pilot-timing.3','registered pilot requires guarded timing');
  requireScientificPilotTimingV2(p.pilotTiming,p.campaignId,p.configurationHash);
 }
 return p;
}
export const scientificUpstreamRegistryKeyV2=(campaignId:string)=>({pk:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaignId}`,sk:'BINDING'});
export interface ScientificUpstreamBindingV2 {
 schemaVersion:'14B.scientific-upstream-binding.1';profileHash:string;dispatcher:DispatcherPinsV2;launch:LaunchAdmissionV2;
}
export function parseScientificUpstreamBindingV2(p:ScientificUpstreamProfileV2,raw:string):ScientificUpstreamBindingV2{
 p=parseScientificUpstreamProfileV2(encode(p),digest(encode(p)));assert(typeof raw==='string'&&Buffer.byteLength(raw)<=16384);
 const b=JSON.parse(raw) as ScientificUpstreamBindingV2;exact(b,['schemaVersion','profileHash','dispatcher','launch']);assert.equal(encode(b),raw);
 assert.equal(b.schemaVersion,'14B.scientific-upstream-binding.1');assert.equal(b.profileHash,digest(encode(p)));
 const d=parseDispatcherPinsV2(encode(b.dispatcher)),g=parseControllerPinsV2(encode(b.launch)),o=d.observer;
 assert.equal(o.account,p.account);assert.equal(o.campaignId,p.campaignId);assert.equal(o.configurationHash,p.configurationHash);assert.equal(o.scopeHash,p.scopeHash);
 assert.deepEqual(o.pin,p.validator);assert.deepEqual(o.completion,p.completion);assert.equal(g.campaignId,p.campaignId);assert.equal(g.configurationHash,p.configurationHash);
 assert.deepEqual(g.plan,p.plan);assert.deepEqual(g.observerPlan,o.observerPlan);
 for(const [arn,name,service]of [[d.dispatcherArn,'dispatcher','lambda'],[g.controllerArn,'controller','lambda'],[g.workflowArn,'launch','states'],
  [o.observerPlan.functionArn,'observer','lambda'],[o.observerPlan.workflowVersionArn,'observer','states']]){
  assert(new RegExp(`^arn:aws:${service}:us-east-1:${p.account}:${service==='lambda'?'function':'stateMachine'}:adaptive-rho-dev-scientific-${name}:[1-9][0-9]{0,8}$`).test(arn)&&!/[\r\n]/.test(arn));
 }
 return b;
}
/** Produces a candidate Put item only. No SDK write, receipt, observed-version
 * evidence, funding or human approval is inferred from this structural check. */
export function scientificUpstreamRegistryItemV2(p:ScientificUpstreamProfileV2,b:ScientificUpstreamBindingV2){
 const raw=encode(b);parseScientificUpstreamBindingV2(p,raw);
 return {...scientificUpstreamRegistryKeyV2(p.campaignId),version:'14B.scientific-upstream-registry.1',state:'SEALED',profile_hash:digest(encode(p)),canonical:raw,digest:digest(raw)};
}
export function readScientificUpstreamRegistryItemV2(p:ScientificUpstreamProfileV2,row:any){
 exact(row,['pk','sk','version','state','profile_hash','canonical','digest']);assert.deepEqual({pk:row.pk,sk:row.sk},scientificUpstreamRegistryKeyV2(p.campaignId));
 assert.equal(row.version,'14B.scientific-upstream-registry.1');assert.equal(row.state,'SEALED');assert.equal(row.profile_hash,digest(encode(p)));
 assert(typeof row.canonical==='string'&&Buffer.byteLength(row.canonical)<=16384&&hash(row.digest)&&row.digest===digest(row.canonical),'scientific routing digest mismatch');
 return parseScientificUpstreamBindingV2(p,row.canonical);
}
