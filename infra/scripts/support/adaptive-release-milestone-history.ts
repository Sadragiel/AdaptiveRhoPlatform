/** Fail-closed selector for milestone inputs/readbacks during a cold release
 * continuation. It owns no AWS client and cannot reconstruct history from a
 * live stack which may already have changed. */
import assert from 'node:assert/strict';
import {adaptiveReleaseDependencies,adaptiveReleasePhases,releaseHash,type ReleaseCompletion,type ReleaseJournal,type ReleasePhase,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import type {ExternalReleaseDependency,HistoricalReleaseDependency} from '../../lib/adaptive-release-group.js';
import type {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';
import type {AdaptiveReleaseEvidenceJournal} from './adaptive-release-file-journal.js';

const digest=(value:unknown)=>{assert.equal(typeof value,'string');assert.match(value as string,/^sha256:[a-f0-9]{64}$/);};
function validatePair(phase:ReleasePhase,plan:ReleaseTransactionPlan,completion:ReleaseCompletion){
 assert.deepEqual(Object.keys(plan).sort(),['schemaVersion','phase','stack','approvalId','inputHash','templateHash','baselineHash','otherStackHash','reviewedEffectsHash','issuedAt','expiresAt','dependencyReceipts'].sort());
 assert.equal(plan.schemaVersion,'14B.adaptive-release-transaction.1');assert.equal(plan.phase,phase);assert.match(plan.approvalId,/^[A-Z][A-Z0-9-]{1,127}$/);
 for(const value of [plan.inputHash,plan.templateHash,plan.baselineHash,plan.otherStackHash,plan.reviewedEffectsHash])digest(value);
 assert(Number.isSafeInteger(plan.issuedAt)&&Number.isSafeInteger(plan.expiresAt)&&plan.expiresAt>plan.issuedAt);
 assert.deepEqual(Object.keys(plan.dependencyReceipts).sort(),[...adaptiveReleaseDependencies[phase]].sort());for(const value of Object.values(plan.dependencyReceipts))digest(value);
 assert.deepEqual(Object.keys(completion).sort(),['at','templateHash','otherStackHash','planHash','qualifiedReadbackHash','retainedResourceReadbackHash','activeResourcesAbsent','stackStatus'].sort());
 assert(Number.isSafeInteger(completion.at)&&completion.at>=0);for(const value of [completion.templateHash,completion.otherStackHash,completion.planHash,completion.qualifiedReadbackHash,completion.retainedResourceReadbackHash])digest(value);
 assert.equal(completion.activeResourcesAbsent,true);assert.equal(completion.stackStatus,'UPDATE_COMPLETE');assert.equal(releaseHash(plan),completion.planHash,'milestone plan/completion hash mismatch');
 assert.equal(plan.templateHash,completion.templateHash,'milestone template mismatch');assert.equal(plan.otherStackHash,completion.otherStackHash,'milestone opposite-stack mismatch');
 return {plan:structuredClone(plan),completion:structuredClone(completion)};
}
function compact(phase:ReleasePhase,completion:ReleaseCompletion):ExternalReleaseDependency{return {schemaVersion:'14B.external-release-dependency.1',phase,
 installedTemplateHash:completion.templateHash,readbackHash:releaseHash({qualifiedReadbackHash:completion.qualifiedReadbackHash,
  retainedResourceReadbackHash:completion.retainedResourceReadbackHash}),approvalEvidenceHash:completion.planHash};}

export function selectAdaptiveReleaseMilestoneHistory(phase:ReleasePhase,journal:ReleaseJournal,
 historical:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>){
 assert(adaptiveReleasePhases.includes(phase),'unknown milestone history phase');const journalPlan=journal.get(phase+'/plan') as ReleaseTransactionPlan|undefined,
  journalCompletion=journal.get(phase+'/complete') as ReleaseCompletion|ExternalReleaseDependency|undefined,prior=historical[phase];
 if(journalPlan){assert(!prior,'mixed current and historical milestone plan');assert(journalCompletion,'current milestone completion missing');
  return {...validatePair(phase,journalPlan,journalCompletion as ReleaseCompletion),location:'current' as const};}
 assert(prior,'historical milestone plan missing');
 const optional=Object.prototype.hasOwnProperty.call(prior,'adoptedDependencies')?['adoptedDependencies']:[];
 assert.deepEqual(Object.keys(prior).sort(),['schemaVersion','phase','plan','completion',...optional].sort());assert.equal(prior.schemaVersion,'14B.historical-release-dependency.1');assert.equal(prior.phase,phase);
 const selected=validatePair(phase,prior.plan,prior.completion),expected=compact(phase,selected.completion);
 if(journalCompletion)assert.deepEqual(journalCompletion,expected,'historical milestone compact link changed');
 else {
  // A suffix continuation may expose only its exact external boundary in the
  // current journal.  Accept a predecessor below that boundary only when one
  // and only one historical phase directly adopts its compact receipt and
  // that adopting phase is itself linked to a root compact journal receipt.
  // Do not recurse: multi-hop inference would silently widen the durable
  // transaction boundary.
  const anchors=Object.entries(historical).filter(([anchorPhase,value])=>{
   if(anchorPhase===phase||!value?.adoptedDependencies?.[phase])return false;
   assert(adaptiveReleasePhases.includes(anchorPhase as ReleasePhase),'unknown historical anchor phase');
   assert(!journal.get(anchorPhase+'/plan'),'mixed current and historical milestone anchor');
   const root=journal.get(anchorPhase+'/complete');if(!root)return false;
   const anchor=validatePair(anchorPhase as ReleasePhase,value.plan,value.completion);
   assert.deepEqual(root,compact(anchorPhase as ReleasePhase,anchor.completion),'historical milestone anchor compact link changed');
   assert.deepEqual(value.adoptedDependencies[phase],expected,'historical nested compact link changed');return true;
  });
  assert(anchors.length>0,'historical compact milestone receipt missing');assert.equal(anchors.length,1,'ambiguous historical compact milestone receipt');
 }
 return {...selected,location:'historical' as const};
}

export function createAdaptiveReleaseMilestoneHistory(input:{account:string;journal:ReleaseJournal;
 historical:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;inputs:Pick<AdaptiveReleaseInputStore,'load'>;
 evidence:Pick<AdaptiveReleaseEvidenceJournal,'loadPhaseReadback'>}){
 assert.match(input.account,/^\d{12}$/);
 const select=(phase:ReleasePhase)=>selectAdaptiveReleaseMilestoneHistory(phase,input.journal,input.historical);
 return {input:(phase:ReleasePhase)=>{const selected=select(phase);return input.inputs.load(phase,selected.plan.inputHash,input.account);},
  readback:(phase:ReleasePhase)=>{const selected=select(phase);return input.evidence.loadPhaseReadback(phase,selected.completion,input.account);}};
}
