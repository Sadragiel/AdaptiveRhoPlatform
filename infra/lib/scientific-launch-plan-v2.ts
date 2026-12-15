import {contentHash} from './cloud-worker-contract.js';
import {scientificStagesV2,scientificWorkKeyV2,type ScientificStageV2} from './scientific-work-contract-v2.js';
import type {ScientificDispatchV2} from './scientific-dispatch-v2.js';
import type {ScientificLaunchHostV2} from './scientific-launch-request-v2.js';
import {requireScientificPilotTimingV2,type ScientificPilotTimingBindingV2} from './scientific-pilot-timing-v2.js';
export interface LaunchPlanV2 {version:'14B.launch-plan.1';account:string;campaignId:string;configurationHash:string;
 network:ScientificLaunchHostV2;pilotTiming?:ScientificPilotTimingBindingV2;stages:Record<ScientificStageV2,{taskDefinition:string;imageDigest:string;codeRevision:string;workerSeconds:number;settings:ScientificDispatchV2['settings'][]}>;}
const keys=(v:any,want:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==want.sort().join(','))throw Error('invalid launch plan fields');};
export function parseLaunchPlanV2(bytes:Uint8Array):LaunchPlanV2 {
 if(bytes.length>262144)throw Error('launch plan oversized');const p=JSON.parse(Buffer.from(bytes).toString('utf8'));
 keys(p,['version','account','campaignId','configurationHash','network','stages',...(p?.pilotTiming===undefined?[]:['pilotTiming'])]);keys(p.network,['subnet','securityGroup','capacityProvider']);keys(p.stages,[...scientificStagesV2]);
 if(p.version!=='14B.launch-plan.1'||!/^\d{12}$/.test(p.account)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(p.campaignId)||!/^sha256:[a-f0-9]{64}$/.test(p.configurationHash)
  ||!/^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(p.network.subnet)||!/^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(p.network.securityGroup)||!['FARGATE','FARGATE_SPOT'].includes(p.network.capacityProvider))throw Error('invalid launch plan scope');
 const pilot=p.pilotTiming===undefined?undefined:requireScientificPilotTimingV2(p.pilotTiming,p.campaignId,p.configurationHash);
 for(const stage of scientificStagesV2){const s=p.stages[stage];keys(s,['taskDefinition','imageDigest','codeRevision','workerSeconds','settings']);
  if(!new RegExp(`^arn:aws:ecs:us-east-1:${p.account}:task-definition/adaptive-rho-dev-scientific-${stage}:[1-9][0-9]*$`).test(s.taskDefinition)
   ||!/^sha256:[a-f0-9]{64}$/.test(s.imageDigest)||! /^[a-f0-9]{40}$/.test(s.codeRevision)||!Number.isSafeInteger(s.workerSeconds)||s.workerSeconds<1||(pilot&&stage==='execution'?s.workerSeconds!==pilot.workerSeconds:s.workerSeconds>420)
   ||!Array.isArray(s.settings)||s.settings.length!==(stage==='execution'?2:1))throw Error('invalid launch stage');
  const seen=new Set();for(const ref of s.settings){keys(ref,['key','version_id','sha256','bytes']);
   if(!/^sha256:[a-f0-9]{64}$/.test(ref.sha256)||ref.key!==`${scientificWorkKeyV2(p.campaignId,p.configurationHash,stage)}/settings/${ref.sha256.slice(7)}`
    ||typeof ref.version_id!=='string'||!ref.version_id||ref.version_id==='null'||ref.version_id.length>1024||/[\x00-\x1f\x7f]/.test(ref.version_id)
    ||!Number.isSafeInteger(ref.bytes)||ref.bytes<2||ref.bytes>262144||seen.has(ref.sha256))throw Error('invalid immutable settings');seen.add(ref.sha256);}
 }
 return p;
}
/** Reproducible identity; no new random attempt/token on redelivery. */
export function launchAttemptIdentityV2(p:LaunchPlanV2,stage:ScientificStageV2,index:number){
 if(!scientificStagesV2.includes(stage)||!Number.isInteger(index)||index<0||index>=(stage==='execution'?2:1))throw Error('invalid launch slot');
 const hex=contentHash(Buffer.from(JSON.stringify([p.campaignId,p.configurationHash,stage,index]))).slice(7);
 return {attempt:`${stage}-${index}`,launchToken:`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`};
}
