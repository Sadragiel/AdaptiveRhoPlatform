import {identifyScientificOperatorPlanV2,scientificOperatorPhasesV2,type ScientificOperatorPlanV2,type ScientificOperatorJournalV2,type ScientificOperatorPhaseV2} from './scientific-operator-sequence-v2.js';
/** Read-only reconciliation report. Verification success is NOT authorization
 * to acknowledge pending intent or resume mutations. No journal writes here.
 * Any verification error (including AccessDenied) propagates immediately. */
export async function reconcileScientificOperatorV2(plan:ScientificOperatorPlanV2,journal:ScientificOperatorJournalV2,
 verify:(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2)=>Promise<void>,clock=()=>Math.floor(Date.now()/1000)){
 const frozen=structuredClone(plan),review=identifyScientificOperatorPlanV2(frozen);
 if(journal.campaign!==frozen.budget.launch.campaignId||journal.planHash!==review.planHash)throw Error('reconciliation identity mismatch');
 const states=await Promise.all(scientificOperatorPhasesV2.map(async phase=>({phase,status:await journal.status(phase)})));
 let suffix=false,pending=false;
 for(const {status}of states){
  if(!['absent','verified','pending'].includes(status))throw Error('invalid reconciliation journal');
  if(status==='absent'){suffix=true;continue;}
  if(suffix||pending)throw Error('non-prefix reconciliation journal');
  if(status==='pending')pending=true;
 }
 const confirmed:ScientificOperatorPhaseV2[]=[];
 for(const {phase,status}of states){if(status==='absent')break;await verify(structuredClone(frozen),phase);confirmed.push(phase);}
 return {planHash:review.planHash,confirmed,states,pendingIntent:states.find(s=>s.status==='pending')?.phase??null,
  journalModified:false,mutationsAuthorized:false,scientificResultsVerified:false};
}
