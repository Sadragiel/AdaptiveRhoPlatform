/** Sequential, receipt-driven group coordinator. No AWS SDK, implicit grants,
 * automatic rollback, expiry renewal, funding or experiment authority. */
import assert from 'node:assert/strict';
import {adaptiveReleasePhases,adaptiveReleaseDependencies,releaseHash,advanceReleaseTransaction,validateReleaseInProgressAdoption,type ReleaseInProgressAdoption,type ReleasePhase,type ReleaseStack,type ReleaseTransactionPlan,type ReleaseTransactionPorts,type ReleaseJournal,type ReleaseCompletion} from './adaptive-release-transaction.js';
import {progressAdaptiveRelease} from './adaptive-release-progress.js';
import {adaptiveReleaseAuxiliaryKinds,validateAdaptiveReleaseAuxiliaryAdoption,type AdaptiveReleaseAuxiliaryAdoption,type AdaptiveReleaseAuxiliaryKind} from './adaptive-release-auxiliary.js';
export interface AdaptiveReleaseGroupPlan {
  schemaVersion:'14B.adaptive-release-group.1';approvalId:string;issuedAt:number;expiresAt:number;
  /** Hash of frozen inputs/composer sources, reviewed effects and activation
   * scope. It is NOT a financial or effective-permission PASS. */
  approvedInventoryHash:string;initialStackHashes:Record<ReleaseStack,string>;
}
export interface ReleaseGroupContext {
  group:AdaptiveReleaseGroupPlan;phase:ReleasePhase;stackHashes:Record<ReleaseStack,string>;
  completed:Partial<Record<ReleasePhase,ReleaseCompletion>>;completedPlans:Partial<Record<ReleasePhase,ReleaseTransactionPlan>>;dependencyReceipts:Record<string,string>;
  /** Exact local-only history for omitted ancestors. It is evidence for
   * materialization, never a substitute for the external dependency receipt
   * used by the release transaction. */
  historicalCompleted:Partial<Record<ReleasePhase,ReleaseCompletion>>;historicalPlans:Partial<Record<ReleasePhase,ReleaseTransactionPlan>>;
  /** Receipts for reviewed immutable operations outside CloudFormation. They
   * are release evidence, never phase-dependency substitutes. */
  auxiliaryReceipts:Partial<Record<'scientific-launch-plan'|'launch-capsule'|'scientific-upstream-routing',string>>;
  recordedPlan?:ReleaseTransactionPlan;
}
export interface ReleaseGroupPorts {
  now():number;
  /** READ-ONLY/local preparation: load durable checked inputs on resume, not
   * rebuild them from a stack already partly updated. Required immutable
   * publication/registration must have its own reviewed authority and durable
   * receipt before materialization; this callback cannot silently perform it. */
  materialize(context:ReleaseGroupContext):Promise<{plan:ReleaseTransactionPlan;ports:ReleaseTransactionPorts}>;
  /** Explicit approval evaluator for the exact materialized phase plan. A
   * single reviewed group can authorize all in-scope phases without UI pauses.
   * There is intentionally NO default "return releaseHash(plan)" evaluator. */
  authorize(context:ReleaseGroupContext,plan:ReleaseTransactionPlan):Promise<string|undefined>;
  wait(milliseconds:number):Promise<void>;
  progress(phase:ReleasePhase,status:string):Promise<void>;
  /** Optional production hook. It may advance only the two durable auxiliary
   * transactions and must return their content hashes. Materializers remain
   * read-only. */
  beforePhase?(context:ReleaseGroupContext,mode:'execute'|'prepare'|'reconcile'):Promise<Partial<Record<'scientific-launch-plan'|'launch-capsule'|'scientific-upstream-routing',string>>>;
  /** Recheck actual final BOTH stacks, resource configuration and readiness.
   * A chain of historical COMPLETE receipts alone is insufficient. */
  verifyFinal(context:ReleaseGroupContext):Promise<{at:number;stackHashes:Record<ReleaseStack,string>;readbackHash:string;readinessHash:string}>;
}
export interface ExternalReleaseDependency {
  schemaVersion:'14B.external-release-dependency.1';phase:ReleasePhase;
  installedTemplateHash:string;readbackHash:string;approvalEvidenceHash:string;
}
export interface HistoricalReleaseDependency {
  schemaVersion:'14B.historical-release-dependency.1';phase:ReleasePhase;
  plan:ReleaseTransactionPlan;completion:ReleaseCompletion;
  /** Exact external receipts adopted by this historical transaction. This is
   * evidence only: it cannot authorize a phase in the current transaction. */
  adoptedDependencies?:Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
}
const stacks=['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'] as const;
const digest=(v:any)=>{assert.equal(typeof v,'string');assert.equal(v.length,71);assert.match(v,/^sha256:[a-f0-9]{64}$/);};
function validate(g:AdaptiveReleaseGroupPlan){
  assert.deepEqual(Object.keys(g).sort(),['schemaVersion','approvalId','issuedAt','expiresAt','approvedInventoryHash','initialStackHashes'].sort());
  assert.equal(g.schemaVersion,'14B.adaptive-release-group.1');assert.match(g.approvalId,/^[A-Z][A-Z0-9-]{1,127}$/);assert(!/[\r\n]/.test(g.approvalId));
  assert(Number.isSafeInteger(g.issuedAt)&&g.issuedAt>=0&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>g.issuedAt&&g.expiresAt-g.issuedAt<=86400);
  digest(g.approvedInventoryHash);assert.deepEqual(Object.keys(g.initialStackHashes).sort(),[...stacks].sort());for(const h of Object.values(g.initialStackHashes))digest(h);
}
export function releasePlanForGroup(context:ReleaseGroupContext,composition:{inputHash:string;templateHash:string;baselineHash:string;otherStackHash:string;reviewedEffectsHash:string}):ReleaseTransactionPlan {
  const {group,phase}=context;validate(group);return {schemaVersion:'14B.adaptive-release-transaction.1',phase,
    stack:phase==='parent-cutover'?stacks[1]:stacks[0],approvalId:group.approvalId,issuedAt:group.issuedAt,expiresAt:group.expiresAt,
    inputHash:composition.inputHash,templateHash:composition.templateHash,baselineHash:composition.baselineHash,
    otherStackHash:composition.otherStackHash,reviewedEffectsHash:composition.reviewedEffectsHash,dependencyReceipts:structuredClone(context.dependencyReceipts)};
}
export async function progressAdaptiveReleaseGroup(raw:AdaptiveReleaseGroupPlan,journal:ReleaseJournal,ports:ReleaseGroupPorts,
  options:{mode:'execute'|'prepare'|'reconcile';maximumPolls:number;intervalMilliseconds:number;
    /** Ordered subset for an already-installed predecessor graph. This does not
     * turn omitted work into PASS: every omitted direct dependency must carry
     * an independently reviewed immutable receipt in externalDependencies. */
    phases?:readonly ReleasePhase[];externalDependencies?:Partial<Record<ReleasePhase,ExternalReleaseDependency>>;
    historicalDependencies?:Partial<Record<ReleasePhase,HistoricalReleaseDependency>>;
    inProgressAdoptions?:Partial<Record<ReleasePhase,ReleaseInProgressAdoption>>;
    auxiliaryAdoptions?:Partial<Record<AdaptiveReleaseAuxiliaryKind,AdaptiveReleaseAuxiliaryAdoption>>;requireAuxiliaryMilestones?:true}){
  const group=structuredClone(raw);validate(group);assert(['execute','prepare','reconcile'].includes(options.mode));
  assert(Number.isSafeInteger(options.maximumPolls)&&options.maximumPolls>=0&&options.maximumPolls<=120);
  assert(Number.isSafeInteger(options.intervalMilliseconds)&&options.intervalMilliseconds>=1000&&options.intervalMilliseconds<=15000);
  assert(options.maximumPolls*options.intervalMilliseconds<=600000);
  const selected=options.phases?[...options.phases]:[...adaptiveReleasePhases],external=structuredClone(options.externalDependencies??{}),
    historical=structuredClone(options.historicalDependencies??{}),adoptions=structuredClone(options.inProgressAdoptions??{}),auxiliaryAdoptions=structuredClone(options.auxiliaryAdoptions??{});
  for(const [kind,value] of Object.entries(auxiliaryAdoptions)){assert(adaptiveReleaseAuxiliaryKinds.includes(kind as AdaptiveReleaseAuxiliaryKind));
    const adoption=validateAdaptiveReleaseAuxiliaryAdoption(value as AdaptiveReleaseAuxiliaryAdoption);assert.equal(adoption.plan.kind,kind);}
  assert(selected.length>0&&new Set(selected).size===selected.length,'empty/duplicate selected release phases');
  assert.deepEqual([...selected].sort((a,b)=>adaptiveReleasePhases.indexOf(a)-adaptiveReleasePhases.indexOf(b)),selected,'selected release phases out of order');
  const validateExternal=(phase:string,value:ExternalReleaseDependency)=>{assert(adaptiveReleasePhases.includes(phase as ReleasePhase));
    assert.deepEqual(Object.keys(value).sort(),['schemaVersion','phase','installedTemplateHash','readbackHash','approvalEvidenceHash'].sort());
    assert.equal(value.schemaVersion,'14B.external-release-dependency.1');assert.equal(value.phase,phase);digest(value.installedTemplateHash);digest(value.readbackHash);digest(value.approvalEvidenceHash);};
  for(const [phase,value] of Object.entries(external)){assert(!selected.includes(phase as ReleasePhase),'selected phase cannot also be external');validateExternal(phase,value);}
  const neededExternal=new Set<ReleasePhase>();
  for(const phase of selected)for(const dependency of adaptiveReleaseDependencies[phase])if(!selected.includes(dependency))neededExternal.add(dependency);
  assert.deepEqual(Object.keys(external).sort(),[...neededExternal].sort(),'external dependency set is not the exact selected-phase boundary');
  for(const [phase,value] of Object.entries(historical)){
    assert(!selected.includes(phase as ReleasePhase),'selected phase cannot also be historical');
    assert.deepEqual(Object.keys(value).sort(),['schemaVersion','phase','plan','completion',...(value.adoptedDependencies?['adoptedDependencies']:[])].sort());
    assert.equal(value.schemaVersion,'14B.historical-release-dependency.1');assert.equal(value.phase,phase);assert.equal(value.plan.phase,phase);
    assert.equal(releaseHash(value.plan),value.completion.planHash,'historical plan/completion mismatch');
    assert.equal(value.plan.templateHash,value.completion.templateHash,'historical template mismatch');
    assert.equal(value.plan.otherStackHash,value.completion.otherStackHash,'historical opposite-stack mismatch');
    assert.equal(value.completion.activeResourcesAbsent,true);assert.equal(value.completion.stackStatus,'UPDATE_COMPLETE');
    for(const [dependency,receipt] of Object.entries(value.adoptedDependencies??{}))validateExternal(dependency,receipt);
  }
  const historicalBoundary=new Set<ReleasePhase>(Object.keys(external).filter(k=>historical[k as ReleasePhase]).map(k=>k as ReleasePhase));
  const queue=[...historicalBoundary],processed=new Set<ReleasePhase>();
  while(queue.length){const phase=queue.shift()!;if(processed.has(phase))continue;processed.add(phase);const value=historical[phase]!;
    const adopted=value.adoptedDependencies??{},usedAdopted=new Set<string>();
    for(const dependency of Object.keys(value.plan.dependencyReceipts) as ReleasePhase[]){const predecessor=historical[dependency];assert(predecessor,'historical predecessor missing: '+dependency);
      const actual=value.plan.dependencyReceipts[dependency],direct=releaseHash(predecessor.completion),receipt=adopted[dependency];
      if(actual===direct)assert(!receipt,'surplus adopted historical dependency: '+dependency);
      else {assert(receipt,'historical receipt chain mismatch');assert.equal(actual,releaseHash(receipt),'historical adopted receipt mismatch');usedAdopted.add(dependency);
        assert.equal(receipt.installedTemplateHash,predecessor.completion.templateHash);assert.equal(receipt.approvalEvidenceHash,predecessor.completion.planHash);
        assert.equal(receipt.readbackHash,releaseHash({qualifiedReadbackHash:predecessor.completion.qualifiedReadbackHash,retainedResourceReadbackHash:predecessor.completion.retainedResourceReadbackHash}));}
      if(!historicalBoundary.has(dependency)){historicalBoundary.add(dependency);queue.push(dependency);}
    }
    assert.deepEqual(Object.keys(adopted).sort(),[...usedAdopted].sort(),'historical adopted dependency set is not exact');
  }
  assert.deepEqual(Object.keys(historical).sort(),[...historicalBoundary].sort(),'historical dependency set is not the exact external ancestry');
  for(const [phase,value] of Object.entries(external)){const h=historical[phase as ReleasePhase];if(!h)continue;
    assert.equal(value.installedTemplateHash,h.completion.templateHash);assert.equal(value.approvalEvidenceHash,h.completion.planHash);
    assert.equal(value.readbackHash,releaseHash({qualifiedReadbackHash:h.completion.qualifiedReadbackHash,retainedResourceReadbackHash:h.completion.retainedResourceReadbackHash}));}
  assert.deepEqual(Object.keys(adoptions).sort(),Object.keys(adoptions).filter(phase=>selected.includes(phase as ReleasePhase)).sort(),
    'in-progress adoption is outside selected phases');
  assert(Object.keys(adoptions).length<=1,'only one bounded in-progress adoption is supported');
  // An adopted change set was created from the predecessor receipt embedded in
  // its original plan.  The compact external boundary is independently proven
  // against the same historical completion above, but it has a different
  // schema (and therefore a different hash).  Preserve the exact historical
  // completion receipt for the adopted phase; otherwise the renewed plan would
  // no longer identify the already-created change set.
  const adoptedHistoricalDependencies=new Set<ReleasePhase>();
  for(const [phase,adoption] of Object.entries(adoptions) as [ReleasePhase,ReleaseInProgressAdoption][]){
    assert.deepEqual(Object.keys(adoption.priorPlan.dependencyReceipts).sort(),[...adaptiveReleaseDependencies[phase]].sort(),
      'adopted phase dependency set changed');
    for(const dependency of adaptiveReleaseDependencies[phase]){
      const predecessor=historical[dependency],boundary=external[dependency];
      assert(predecessor&&boundary,'adopted dependency requires exact historical and external evidence: '+dependency);
      assert.equal(adoption.priorPlan.dependencyReceipts[dependency],releaseHash(predecessor.completion),
        'adopted dependency is not the exact historical completion: '+dependency);
      adoptedHistoricalDependencies.add(dependency);
    }
  }
  const invocation={group,selected,external,...(options.historicalDependencies?{historical}:{}),...(options.inProgressAdoptions?{adoptions}:{}),
    ...(options.auxiliaryAdoptions?{auxiliaryAdoptions}:{})};const saved=journal.get('group/plan');if(saved)assert.deepEqual(saved,invocation,'group selection changed; do not reuse its journal');else journal.putExclusive('group/plan',invocation);
  for(const [phase,value] of Object.entries(external)){const key=phase+'/complete',journalValue=adoptedHistoricalDependencies.has(phase as ReleasePhase)?historical[phase as ReleasePhase]!.completion:value,
    prior=journal.get(key);if(prior)assert.deepEqual(prior,journalValue,'external dependency receipt changed');else journal.putExclusive(key,journalValue);}
  const stackHashes=structuredClone(group.initialStackHashes),completed:Partial<Record<ReleasePhase,ReleaseCompletion>>={},completedPlans:Partial<Record<ReleasePhase,ReleaseTransactionPlan>>={},auxiliaryReceipts:Partial<Record<'scientific-launch-plan'|'launch-capsule'|'scientific-upstream-routing',string>>={};let awsWrites=0,polls=0;
  let finalContext!:ReleaseGroupContext;
  for(const phase of selected){
    const recorded=journal.get(phase+'/plan') as ReleaseTransactionPlan|undefined,receipt=journal.get(phase+'/complete');
    assert(!receipt||recorded,'orphan phase completion');
    const context:ReleaseGroupContext={group,phase,stackHashes:structuredClone(stackHashes),completed:structuredClone(completed),completedPlans:structuredClone(completedPlans),
      historicalCompleted:Object.fromEntries(Object.entries(historical).map(([k,v])=>[k,v.completion])),historicalPlans:Object.fromEntries(Object.entries(historical).map(([k,v])=>[k,v.plan])),auxiliaryReceipts:structuredClone(auxiliaryReceipts),
      dependencyReceipts:Object.fromEntries(adaptiveReleaseDependencies[phase].map(k=>{
        if(completed[k])return[k,releaseHash(completed[k])];
        if(adoptions[phase])return[k,adoptions[phase]!.priorPlan.dependencyReceipts[k]];
        const adopted=external[k];assert(adopted,'uncompleted prerequisite: '+k);return[k,releaseHash(adopted)];})),...(recorded?{recordedPlan:recorded}:{})};
    if(ports.beforePhase){const found=await ports.beforePhase(structuredClone(context),options.mode);for(const [kind,hash] of Object.entries(found)){digest(hash);const prior=auxiliaryReceipts[kind as keyof typeof auxiliaryReceipts];if(prior)assert.equal(prior,hash,'auxiliary receipt changed');else auxiliaryReceipts[kind as keyof typeof auxiliaryReceipts]=hash;}
      context.auxiliaryReceipts=structuredClone(auxiliaryReceipts);}
    if(options.requireAuxiliaryMilestones&&adaptiveReleasePhases.indexOf(phase)>=adaptiveReleasePhases.indexOf('launch-binding')){
      assert(auxiliaryReceipts['scientific-launch-plan'],'scientific launch plan milestone incomplete');assert(auxiliaryReceipts['launch-capsule'],'launch capsule milestone incomplete');assert(auxiliaryReceipts['scientific-upstream-routing'],'scientific routing milestone incomplete');}
    let p:ReleaseTransactionPlan,phasePorts:ReleaseTransactionPorts|undefined;
    if(receipt)p=recorded!;
    else {const prepared=await ports.materialize(structuredClone(context));p=prepared.plan;phasePorts=prepared.ports;if(recorded)assert.deepEqual(p,recorded,'materializer changed a durable phase');}
    const adoption=adoptions[phase];if(adoption)validateReleaseInProgressAdoption(p,adoption);
    const stack=phase==='parent-cutover'?stacks[1]:stacks[0],other=stack===stacks[0]?stacks[1]:stacks[0];
    assert.equal(p.phase,phase);assert.equal(p.stack,stack);assert.equal(p.approvalId,group.approvalId);assert.equal(p.issuedAt,group.issuedAt);assert.equal(p.expiresAt,group.expiresAt);
    assert.deepEqual(p.dependencyReceipts,context.dependencyReceipts);assert.equal(p.baselineHash,stackHashes[stack],'broken same-stack receipt chain');assert.equal(p.otherStackHash,stackHashes[other],'other-stack drift between phases');
    if(receipt){
      // Reuse the transaction's complete validation, with a port that CANNOT
      // call the network. Completion is explicitly historical here.
      const noCalls=new Proxy({now:ports.now},{get:(target,key)=>key==='now'?target.now:()=>{throw Error('historical receipt attempted AWS access');}}) as ReleaseTransactionPorts;
      await advanceReleaseTransaction(p,journal,noCalls,'reconcile');completed[phase]=receipt as ReleaseCompletion;
    }else{
      let authorizedPlanHash:string|undefined;
      const pendingExecution=journal.get(phase+'/execute-change-set-intent');
      if(options.mode!=='reconcile'&&!pendingExecution){
        if(ports.now()<group.issuedAt||ports.now()>=group.expiresAt)return {status:'approval-expired' as const,phase,awsWrites,polls};
        authorizedPlanHash=await ports.authorize(structuredClone(context),structuredClone(p));
        if(authorizedPlanHash===undefined)return {status:'approval-required' as const,phase,planHash:releaseHash(p),awsWrites,polls};
        assert.equal(authorizedPlanHash,releaseHash(p),'approval is not for this exact plan');
      }
      // An already-sent execute may be read after approval expiry; never resend
      // it or demand a write grant just to discover its actual outcome.
      const result=await progressAdaptiveRelease(p,journal,phasePorts!,{mode:pendingExecution?'reconcile':options.mode,authorizedPlanHash,adoption,
        maximumPolls:Math.max(0,options.maximumPolls-polls),intervalMilliseconds:options.intervalMilliseconds,wait:ports.wait,
        progress:async r=>{await ports.progress(phase,r.status);}});
      awsWrites+=result.awsWrites;polls+=result.polls;
      if(result.status!=='complete'&&result.status!=='already-complete')return {status:'phase-pending' as const,phase,phaseStatus:result.status,awsWrites,polls};
      completed[phase]=result.receipt;
    }
    completedPlans[phase]=p;stackHashes[stack]=p.templateHash;finalContext={...context,auxiliaryReceipts:structuredClone(auxiliaryReceipts),stackHashes:structuredClone(stackHashes),completed:structuredClone(completed),completedPlans:structuredClone(completedPlans)};
  }
  const verification=await ports.verifyFinal(structuredClone(finalContext));assert(Number.isSafeInteger(verification.at)&&verification.at<=ports.now()&&ports.now()-verification.at<=300);
  assert.deepEqual(verification.stackHashes,stackHashes);digest(verification.readbackHash);digest(verification.readinessHash);
  // Selection and adopted predecessors are part of the release identity. A
  // five-phase operational cutover must never be reported with the same group
  // hash as a thirteen-phase deployment which happens to share the time box.
  const proof={groupHash:releaseHash(invocation),receiptsHash:releaseHash({external,completed,auxiliaryReceipts}),stackHashes,readbackHash:verification.readbackHash,readinessHash:verification.readinessHash};
  const prior=journal.get('group/complete');if(prior){assert.equal((prior as any).groupHash,proof.groupHash);assert.equal((prior as any).receiptsHash,proof.receiptsHash);assert.deepEqual((prior as any).stackHashes,stackHashes);}
  else journal.putExclusive('group/complete',proof);
  return {status:'group-deployment-verified' as const,awsWrites,polls,proof,verifiedAt:verification.at,launchAuthorized:false};
}
