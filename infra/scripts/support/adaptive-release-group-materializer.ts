/** Production-safe bridge between the receipt-driven group coordinator and
 * phase-specific live observation. It owns the invariants common to all 13
 * phases: exact current two-stack hashes, durable account-redacted inputs,
 * deterministic composition, and restart from the frozen input rather than
 * reconstruction from an already-mutated stack. Importing this module has no
 * AWS side effects. */
import assert from 'node:assert/strict';
import {readAdaptiveReleaseBaseline} from './adaptive-release-baseline.js';
import {AdaptiveReleaseInputStore} from './adaptive-release-input-store.js';
import {AdaptiveReleaseEvidenceJournal} from './adaptive-release-file-journal.js';
import {composeAdaptiveReleasePhase,createAdaptiveReleasePhasePorts,type ReleasePhaseInput} from './adaptive-release-phase-factory.js';
import type {ReleaseCfnDependencies} from './adaptive-release-cfn-transport.js';
import {releasePlanForGroup,type ReleaseGroupContext} from '../../lib/adaptive-release-group.js';
import {releaseHash,type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import type {ExecutionCutoverDependencies} from './adaptive-execution-cutover-ports.js';
import type {FinalCutoverDependencies} from './adaptive-final-cutover-ports.js';

type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>&{
  executionReadiness?:ExecutionCutoverDependencies['readiness'];
  finalReadiness?:FinalCutoverDependencies['readiness'];
};
export interface LiveMaterializationView {
  context:ReleaseGroupContext;
  baseline:Awaited<ReturnType<typeof readAdaptiveReleaseBaseline>>;
  /** Exact predecessor readback persisted by the transport and pinned by the
   * completion receipt. It is never synthesized from a version increment. */
  predecessor(phase:ReleasePhase):{qualified:any;retained:any};
  predecessorInput(phase:ReleasePhase):ReleasePhaseInput;
}
export type LivePhaseInputObserver=(view:LiveMaterializationView)=>Promise<ReleasePhaseInput>;

export function createAdaptiveReleaseGroupMaterializer(options:{account:string;inputDirectory:string;evidenceDirectory:string},
  dependencies:Dependencies,observe:LivePhaseInputObserver){
  assert.match(options.account,/^\d{12}$/);assert.equal(typeof observe,'function');
  const inputs=new AdaptiveReleaseInputStore(options.inputDirectory),evidence=new AdaptiveReleaseEvidenceJournal(options.evidenceDirectory);
  return async(context:ReleaseGroupContext)=>{
    let input:ReleasePhaseInput;
    if(context.recordedPlan){
      // Resume is local and deterministic. In particular, do not inspect the
      // now-modified stack to recreate the original phase input.
      input=inputs.load(context.phase,context.recordedPlan.inputHash,options.account);
    }else{
      const baseline=await readAdaptiveReleaseBaseline(dependencies.call,options.account,dependencies.now),stack=context.phase==='parent-cutover'?
        'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane',other=stack==='AdaptiveRhoPlatform-dev-ExecutionPlane'?
          'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane';
      assert.equal(baseline.stacks[stack].templateHash,context.stackHashes[stack],'materialization stack baseline drift');
      assert.equal(baseline.stacks[other].templateHash,context.stackHashes[other],'materialization opposite-stack drift');
      const predecessor=(phase:ReleasePhase)=>{const receipt=context.completed[phase]??context.historicalCompleted[phase];assert(receipt,'predecessor phase is not complete');
        return evidence.loadPhaseReadback(phase,receipt,options.account);};
      const predecessorInput=(phase:ReleasePhase)=>{assert(context.completed[phase]??context.historicalCompleted[phase],'predecessor phase is not complete');const plan=context.completedPlans[phase]??context.historicalPlans[phase];
        assert(plan,'predecessor phase plan is not durable');return inputs.load(phase,plan.inputHash,options.account);};
      input=await observe({context:structuredClone(context),baseline,predecessor,predecessorInput});
      assert.equal(input.account,options.account);const composed=composeAdaptiveReleasePhase(context.phase,input);
      assert.equal(composed.baselineHash,context.stackHashes[stack]);assert.equal(composed.otherStackHash,context.stackHashes[other]);
      assert.equal(inputs.capture(context.phase,input),composed.inputHash);
      // Phase composers deliberately strip unstable live fields (for example
      // Lambda RevisionId/LastModified). Continue with exactly the canonical
      // object that was frozen, never the caller-owned raw observation.
      input=composed.input;
      // Observation may contain many API calls. Re-read both stacks before
      // returning a mutation-capable adapter so drift cannot be hidden inside
      // the materialization window.
      const after=await readAdaptiveReleaseBaseline(dependencies.call,options.account,dependencies.now);
      assert.equal(after.stacks[stack].templateHash,composed.baselineHash,'stack drift during phase materialization');
      assert.equal(after.stacks[other].templateHash,composed.otherStackHash,'opposite stack drift during phase materialization');
    }
    const composition=composeAdaptiveReleasePhase(context.phase,input),plan=releasePlanForGroup(context,composition);
    if(context.recordedPlan)assert.deepEqual(plan,context.recordedPlan,'stored input no longer reproduces durable phase plan');
    assert.equal(releaseHash(input),plan.inputHash);
    return {plan,ports:createAdaptiveReleasePhasePorts(plan,input,dependencies)};
  };
}
