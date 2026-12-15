/** Production glue for the two durable non-CFN milestones. It is deliberately
 * separate from phase materialization: observers stay read-only, while this
 * hook can write only through exact auxiliary plans approved by its caller. */
import assert from 'node:assert/strict';
import {adaptiveReleaseAuxiliaryKinds,adoptAdaptiveReleaseAuxiliary,advanceAdaptiveReleaseAuxiliary,type AdaptiveReleaseAuxiliaryAdoption,type AdaptiveReleaseAuxiliaryKind,type AdaptiveReleaseAuxiliaryPlan,type AdaptiveReleaseAuxiliaryPorts,type AdaptiveReleaseAuxiliaryPredecessor} from '../../lib/adaptive-release-auxiliary.js';
import {adaptiveReleasePhases,releaseHash,type ReleaseJournal,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {ReleaseGroupContext,ReleaseGroupPorts} from '../../lib/adaptive-release-group.js';

type Recipe={payloadHash:string;identityHash:string;ports:AdaptiveReleaseAuxiliaryPorts};
function adaptiveReleaseAuxiliaryPredecessor(context:ReleaseGroupContext,kind:AdaptiveReleaseAuxiliaryKind):AdaptiveReleaseAuxiliaryPredecessor|undefined{
 const afterPhase=kind==='scientific-launch-plan'?undefined:kind==='launch-capsule'?'controller-binding' as ReleasePhase:'upstream-iam' as ReleasePhase;
 if(!afterPhase)return undefined;const current=context.completed[afterPhase];if(current)return {location:'current',receipt:current};
 const historical=context.historicalCompleted[afterPhase];assert(historical,'auxiliary predecessor has not completed');return {location:'historical',receipt:historical};
}
export function adaptiveReleaseAuxiliaryPlan(context:ReleaseGroupContext,kind:AdaptiveReleaseAuxiliaryKind,recipe:Pick<Recipe,'payloadHash'|'identityHash'>):AdaptiveReleaseAuxiliaryPlan{
 const afterPhase=kind==='scientific-launch-plan'?'release-baseline' as const:kind==='launch-capsule'?'controller-binding' as ReleasePhase:'upstream-iam' as ReleasePhase;
 const receipt=afterPhase==='release-baseline'?{group:context.group,selected:adaptiveReleasePhases,external:{}}:
  adaptiveReleaseAuxiliaryPredecessor(context,kind)!.receipt;
 return {schemaVersion:'14B.adaptive-release-auxiliary.1',kind,approvalId:context.group.approvalId,afterPhase,predecessorReceiptHash:releaseHash(receipt),
  payloadHash:recipe.payloadHash,identityHash:recipe.identityHash,issuedAt:context.group.issuedAt,expiresAt:context.group.expiresAt};
}
export function createAdaptiveReleaseMilestoneHook(input:{journal:ReleaseJournal;
 plan(context:ReleaseGroupContext):Promise<Recipe>;launch(context:ReleaseGroupContext):Promise<Recipe>;routing(context:ReleaseGroupContext):Promise<Recipe>;
 authorize(context:ReleaseGroupContext,plan:AdaptiveReleaseAuxiliaryPlan):Promise<string|undefined>;
 adoptions?:Partial<Record<AdaptiveReleaseAuxiliaryKind,AdaptiveReleaseAuxiliaryAdoption>>;}):NonNullable<ReleaseGroupPorts['beforePhase']>{
 return async(context,mode)=>{
  const out=structuredClone(context.auxiliaryReceipts);
  // Carry earlier receipts through intermediate phases without constructing
  // later milestones. The launch plan exists from phase one, but the capsule
  // cannot be built until controller-binding has a durable qualified readback.
  if(context.phase!=='worker-image'&&context.phase!=='launch-binding'){
   if(Object.keys(out).length)return out;
   if(!input.adoptions||Object.keys(input.adoptions).length===0)return out;
   const adopted=Object.keys(input.adoptions).sort(),all=[...adaptiveReleaseAuxiliaryKinds].sort(),freshCapsule=['scientific-launch-plan','scientific-upstream-routing'].sort();
   assert(adopted.length===all.length&&adopted.every((v,i)=>v===all[i])||adopted.length===freshCapsule.length&&adopted.every((v,i)=>v===freshCapsule[i]),
    'post-launch continuation requires all auxiliary adoptions or exact plan/routing adoptions with one fresh capsule');
   const providers=[['scientific-launch-plan',input.plan] as const,['launch-capsule',input.launch] as const,['scientific-upstream-routing',input.routing] as const];
   for(const [kind,provider] of providers){const adoption=input.adoptions[kind];
    const recipe=await provider(structuredClone(context)),predecessor=adaptiveReleaseAuxiliaryPredecessor(context,kind);
    if(adoption){out[kind]=releaseHash(adoptAdaptiveReleaseAuxiliary(adoption,input.journal,recipe,predecessor));continue;}
    assert.equal(kind,'launch-capsule','only launch capsule may be freshly materialized after launch-binding');
    const plan=adaptiveReleaseAuxiliaryPlan(context,kind,recipe),authority=mode==='execute'?await input.authorize(structuredClone(context),structuredClone(plan)):undefined;
    if(mode==='execute'&&authority===undefined)throw Error('approval required for auxiliary '+kind);
    const result=await advanceAdaptiveReleaseAuxiliary(plan,input.journal,recipe.ports,mode==='execute'?'execute':'reconcile',authority,predecessor);
    if(result.status!=='complete'&&result.status!=='already-complete')throw Error(`auxiliary ${kind} ${result.status}`);
    out[kind]=releaseHash(result.receipt);}
   return out;
  }
  const providers=context.phase==='worker-image'?[['scientific-launch-plan',input.plan] as const]:[['scientific-launch-plan',input.plan] as const,['launch-capsule',input.launch] as const,['scientific-upstream-routing',input.routing] as const];
  for(const [kind,provider] of providers){
   if(out[kind])continue;const recipe=await provider(structuredClone(context)),predecessor=adaptiveReleaseAuxiliaryPredecessor(context,kind),adoption=input.adoptions?.[kind];
   if(adoption){const receipt=adoptAdaptiveReleaseAuxiliary(adoption,input.journal,recipe,predecessor);out[kind]=releaseHash(receipt);continue;}
   const plan=adaptiveReleaseAuxiliaryPlan(context,kind,recipe);
   const authority=mode==='execute'?await input.authorize(structuredClone(context),structuredClone(plan)):undefined;
   if(mode==='execute'&&authority===undefined)throw Error('approval required for auxiliary '+kind);
   const result=await advanceAdaptiveReleaseAuxiliary(plan,input.journal,recipe.ports,mode==='execute'?'execute':'reconcile',authority,predecessor);
   if(result.status!=='complete'&&result.status!=='already-complete')throw Error(`auxiliary ${kind} ${result.status}`);
   out[kind]=releaseHash(result.receipt);
  }
  return out;
 };
}
