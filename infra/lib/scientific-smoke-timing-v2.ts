import type {CampaignEnvelopeV2} from './scientific-campaign-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import {requireScientificPilotTimingV2} from './scientific-pilot-timing-v2.js';

/** User-approved technical14B envelope only; not a research-wide runtime cap.
 * Bounds include all sequential allowances; they are not AWS latency guarantees.
 */
export const scientificSmokeTimingV2=Object.freeze({workerMaxSeconds:540,watchdogSeconds:60,
 stopGraceMaxSeconds:30,observationAndStartSeconds:30,companionSeconds:210,parentMarginSeconds:30,parentSeconds:900});
type TimingEnvelope = Pick<CampaignEnvelopeV2,'stages'|'stopGraceSeconds'|'pilotTiming'>;
const shortStages = scientificStagesV2.filter(stage => stage !== 'execution');

export function checkScientificSmokeTimingV2(envelope:Pick<TimingEnvelope,'stages'|'stopGraceSeconds'>){
 return checkShortTiming(envelope,scientificStagesV2);
}

export function checkScientificCampaignTimingV2(envelope:TimingEnvelope,campaign?:string,configurationHash?:string){
 const pilot=envelope.pilotTiming===undefined?undefined
  :requireScientificPilotTimingV2(envelope.pilotTiming,campaign,configurationHash);
 const short=checkShortTiming(envelope,pilot ? shortStages : scientificStagesV2);
 if(pilot && envelope.stages.execution?.taskDeadlineSeconds!==pilot.workerSeconds)
  throw Error('registered pilot execution window differs from reviewed timing');
 return {short,pilot};
}

function checkShortTiming(envelope:Pick<TimingEnvelope,'stages'|'stopGraceSeconds'>,stages:readonly (typeof scientificStagesV2)[number][]){
 const t=scientificSmokeTimingV2;
 if(!envelope.stages||Object.keys(envelope.stages).length!==6||!Number.isSafeInteger(envelope.stopGraceSeconds)
  ||envelope.stopGraceSeconds<1||envelope.stopGraceSeconds>t.stopGraceMaxSeconds)throw Error('invalid technical smoke timing');
 let longest=0;
 for(const stage of stages){const seconds=envelope.stages[stage]?.taskDeadlineSeconds;
  if(!Number.isSafeInteger(seconds)||seconds<1||seconds>t.workerMaxSeconds)throw Error('technical smoke worker exceeds540seconds');
  longest=Math.max(longest,seconds);}
 const total=longest+t.watchdogSeconds+envelope.stopGraceSeconds+t.observationAndStartSeconds+t.companionSeconds+t.parentMarginSeconds;
 if(total>t.parentSeconds)throw Error('technical smoke exceeds parent window');
 return {totalSeconds:total,remainingSeconds:t.parentSeconds-total,handoffSeconds:t.companionSeconds+t.parentMarginSeconds};
}
