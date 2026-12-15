import test from 'node:test';import assert from 'node:assert/strict';
import {progressAdaptiveReleaseGroup,releasePlanForGroup,type AdaptiveReleaseGroupPlan,type ReleaseGroupPorts} from '../lib/adaptive-release-group.js';
import {adaptiveReleasePhases,releaseHash,type ReleaseCompletion,type ReleaseEvidence,type ReleaseInProgressAdoption,type ReleaseIntent,type ReleaseTransactionPorts,type ReleaseJournal,type ReleaseTransactionPlan} from '../lib/adaptive-release-transaction.js';
const execution='AdaptiveRhoPlatform-dev-ExecutionPlane',control='AdaptiveRhoPlatform-dev-ControlPlane';
function fixture(){
  const group:AdaptiveReleaseGroupPlan={schemaVersion:'14B.adaptive-release-group.1',approvalId:'SYNTHETIC-GROUP-NOT-AUTHORITY',issuedAt:900,expiresAt:2000,
    approvedInventoryHash:releaseHash('LOCAL_INVENTORY'),initialStackHashes:{[execution]:releaseHash('execution-before'),[control]:releaseHash('control-before')}},
    records=new Map<string,unknown>(),calls:string[]=[],materialized:string[]=[],plans=new Map<string,ReleaseTransactionPlan>(),state={now:1000,fault:'',blocked:'',pending:'',pendingReads:0,lostAck:'',verify:0},
    journal:ReleaseJournal={get:k=>records.get(k),putExclusive:(k,v)=>{assert(!records.has(k));records.set(k,structuredClone(v));}};
  const ports:ReleaseGroupPorts={now:()=>state.now,async materialize(ctx){
    materialized.push(ctx.phase);const stack=ctx.phase==='parent-cutover'?control:execution,other=stack===execution?control:execution;
    const plan=ctx.recordedPlan??releasePlanForGroup(ctx,{inputHash:releaseHash(ctx.phase+'-input'),templateHash:releaseHash(ctx.phase+'-after'),baselineHash:ctx.stackHashes[stack],
      otherStackHash:ctx.stackHashes[other],reviewedEffectsHash:releaseHash(ctx.phase+'-effects')});
    plans.set(ctx.phase,plan);if(state.fault==='stack-chain')plan.baselineHash=releaseHash('wrong');if(state.fault==='other-chain')plan.otherStackHash=releaseHash('wrong');
    if(state.fault==='renew-expiry')plan.expiresAt=state.now+10000;
    const evidence=(i:any)=>({intentHash:releaseHash(i),proofHash:releaseHash(i.operation+'proof'),identityHash:releaseHash(i.operation+'identity')});
    const write=(op:string,i:any)=>{calls.push(ctx.phase+'/'+op);assert(records.has(ctx.phase+'/'+i.operation+'-intent'));if(state.lostAck===op){state.lostAck='';throw Error('lost ACK');}};
    const phasePorts:ReleaseTransactionPorts={now:()=>state.now,
      inspect:async p=>{if(state.fault==='denied')throw Error('AccessDenied');return{at:state.now,region:'us-east-1',nonRoot:true,permissionsVerified:true,stack:p.stack,stackHash:p.baselineHash,otherStackHash:p.otherStackHash,
        stackStatus:'UPDATE_COMPLETE',otherStackStatus:'UPDATE_COMPLETE',inspectedTasksIdle:true,inspectedWorkflowsIdle:true};},
      publishTemplate:async(_,i)=>{write('publish',i);return evidence(i);},reconcileTemplate:async(_,i)=>evidence(i),
      createChangeSet:async(_,__,i)=>{write('create',i);return evidence(i);},reconcileChangeSet:async(_,__,i)=>evidence(i),
      inspectAdoptedInProgress:async(_p,a)=>({publication:a.publicationAck,changeSet:a.createChangeSetAck}),
      reviewChangeSet:async(p,c)=>({at:state.now,templateHash:p.templateHash,baselineHash:p.baselineHash,otherStackHash:p.otherStackHash,reviewedEffectsHash:p.reviewedEffectsHash,
        standardHash:releaseHash('standard'),detailedHash:releaseHash('detailed'),changeSetIdentityHash:c.identityHash,standardAndDetailedAccepted:true,available:true}),
      executeChangeSet:async(_,__,i)=>write('execute',i),readCompletion:async p=>{
        if(state.pending===ctx.phase&&state.pendingReads-->0)return null;
        return {at:state.now,planHash:releaseHash(p),templateHash:p.templateHash,otherStackHash:p.otherStackHash,qualifiedReadbackHash:releaseHash(ctx.phase+'-actual'),retainedResourceReadbackHash:releaseHash(ctx.phase+'-retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};},
    };return {plan,ports:phasePorts};
  },authorize:async(ctx,p)=>{if(state.blocked===ctx.phase)return undefined;return state.fault==='wrong-approval'?releaseHash('wrong'):releaseHash(p);},
    wait:async()=>{state.now++;},progress:async()=>{},verifyFinal:async ctx=>{state.verify++;return{at:state.fault==='stale-final'?0:state.now,stackHashes:state.fault==='final-drift'?group.initialStackHashes:ctx.stackHashes,readbackHash:releaseHash('FINAL_SYNTHETIC'),readinessHash:releaseHash('NOT_LIVE_READINESS')};}};
  const run=(mode:'execute'|'prepare'|'reconcile'='execute',maximumPolls=3)=>progressAdaptiveReleaseGroup(group,journal,ports,{mode,maximumPolls,intervalMilliseconds:1000});
  return {group,records,calls,materialized,plans,state,journal,ports,run};
}
test('one grouped invocation progresses all thirteen phases with causal two-stack hashes and no substep pause',async()=>{
  const f=fixture(),result=await f.run();assert.equal(result.status,'group-deployment-verified');assert.equal(result.awsWrites,39);assert.equal(f.state.verify,1);
  assert.deepEqual(f.materialized,[...adaptiveReleasePhases]);assert.equal(f.records.size>13,true);assert.equal(result.status==='group-deployment-verified'&&result.launchAuthorized,false);
  const parent=f.plans.get('parent-cutover')!,last=f.plans.get('upstream-activation')!;assert.equal(parent.otherStackHash,f.plans.get('execution-cutover')!.templateHash);assert.equal(last.otherStackHash,parent.templateHash);
});
test('production milestone gate requires both immutable auxiliary receipts before launch binding',async()=>{
  const f=fixture(),seen:string[]=[];f.ports.beforePhase=async context=>{seen.push(context.phase);return adaptiveReleasePhases.indexOf(context.phase)>=adaptiveReleasePhases.indexOf('launch-binding')?
    {'scientific-launch-plan':releaseHash('plan-receipt'),'launch-capsule':releaseHash('capsule-receipt'),'scientific-upstream-routing':releaseHash('routing-receipt')}:
    context.phase==='worker-image'?{'scientific-launch-plan':releaseHash('plan-receipt')}:{};};
  const result=await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,requireAuxiliaryMilestones:true});
  assert.equal(result.status,'group-deployment-verified');assert(seen.includes('launch-binding'));assert.notEqual(result.status==='group-deployment-verified'&&result.proof.receiptsHash,releaseHash({}));
  const blocked=fixture();await assert.rejects(progressAdaptiveReleaseGroup(blocked.group,blocked.journal,blocked.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,requireAuxiliaryMilestones:true}),/milestone incomplete/);
  assert(!blocked.records.has('launch-binding/plan'));
});
test('completed group revalidates final live state but never materializes or replays historical phases',async()=>{
  const f=fixture();await f.run();f.calls.length=0;f.materialized.length=0;f.state.now=5000;assert.equal((await f.run()).status,'group-deployment-verified');
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.materialized,[]);assert.equal(f.state.verify,2);
});
test('missing authority stops at exact phase and resumes the remaining group without repeating accepted phases',async()=>{
  const f=fixture();f.state.blocked='execution-cutover';const first=await f.run();assert.equal(first.status,'approval-required');assert.equal(first.awsWrites,30);
  assert(!f.records.has('execution-cutover/plan'));f.state.blocked='';const n=f.calls.length;assert.equal((await f.run()).status,'group-deployment-verified');assert.equal(f.calls.length-n,9);
});
for(const fault of ['stack-chain','other-chain','renew-expiry','wrong-approval','denied'])test('group rejects '+fault+' without writes or later phases',async()=>{
  const f=fixture();f.state.fault=fault;await assert.rejects(f.run());assert.deepEqual(f.calls,[]);assert.equal(f.materialized.length,1);
});
test('prepare mode never predicts dependent physical versions or proceeds without first readback',async()=>{
  const f=fixture(),r=await f.run('prepare');assert.equal(r.status,'phase-pending');assert.equal(r.awsWrites,2);assert.deepEqual(f.materialized,['worker-image']);
  assert.equal((await f.run()).status,'group-deployment-verified');assert.equal(f.calls.filter(x=>x==='worker-image/publish').length,1);
});
test('pending state is polled within shared group bound and continues automatically',async()=>{
  const f=fixture();f.state.pending='companion';f.state.pendingReads=2;const r=await f.run();assert.equal(r.status,'group-deployment-verified');assert.equal(r.polls,2);assert.equal(r.awsWrites,39);
});
test('bounded polling exhaustion checkpoints; resume does not resend execution',async()=>{
  const f=fixture();f.state.pending='validator';f.state.pendingReads=5;assert.equal((await f.run('execute',1)).status,'phase-pending');assert(!f.records.has('finalizer/plan'));
  f.state.pendingReads=0;assert.equal((await f.run()).status,'group-deployment-verified');assert.equal(f.calls.filter(x=>x==='validator/execute').length,1);
});
for(const op of ['publish','create','execute'])test('group cold resume reconciles lost '+op+' ACK then progresses without duplicate writes',async()=>{
  const f=fixture();f.state.lostAck=op;await assert.rejects(f.run(),/lost ACK/);assert.equal((await f.run()).status,'group-deployment-verified');assert.equal(f.calls.filter(x=>x==='worker-image/'+op).length,1);
});
test('expired group can reconcile a sent execution but cannot start another phase or silently renew',async()=>{
  const f=fixture();f.state.pending='worker-image';f.state.pendingReads=2;await f.run('execute',0);f.state.now=2001;f.state.pendingReads=0;
  const r=await f.run();assert.equal(r.status,'approval-expired');assert(f.records.has('worker-image/complete'));assert(!f.records.has('disabled-hosts/plan'));
});
for(const fault of ['stale-final','final-drift'])test('group cannot complete without fresh final proof: '+fault,async()=>{
  const f=fixture();f.state.fault=fault;await assert.rejects(f.run());assert(!f.records.has('group/complete'));assert.equal(f.calls.length,39);
});
test('group rejects journal tampering and altered frozen inventory',async()=>{
  const f=fixture();await f.run();const saved:any=f.records.get('companion/complete');saved.qualifiedReadbackHash=releaseHash('tampered');await assert.rejects(f.run());
  const g=fixture();await g.run();g.group.approvedInventoryHash=releaseHash('new');await assert.rejects(g.run());
});
test('selected operational release adopts an independently pinned installed upstream without replaying its deployment',async()=>{
  const f=fixture(),phases=['worker-image','disabled-hosts','controller-binding','launch-binding','execution-cutover'] as const,
    upstream={schemaVersion:'14B.external-release-dependency.1' as const,phase:'upstream-iam' as const,installedTemplateHash:releaseHash('INSTALLED_UPSTREAM'),
      readbackHash:releaseHash('EXTERNALLY_REVIEWED_INSTALLED_UPSTREAM'),approvalEvidenceHash:releaseHash('LOCAL_TEST_NOT_AUTHORITY')},upstreamReceipt=releaseHash(upstream);
  const result=await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases,externalDependencies:{'upstream-iam':upstream}});
  assert.equal(result.status,'group-deployment-verified');assert.equal(result.awsWrites,15);assert.deepEqual(f.materialized,[...phases]);
  assert.equal(f.plans.get('launch-binding')!.dependencyReceipts['upstream-iam'],upstreamReceipt);
  assert(!f.records.has('validator/plan'));assert(!f.records.has('upstream-iam/plan'));
});
test('selected release rejects missing, surplus and mutable external dependency evidence before materialization',async()=>{
  const phases=['launch-binding'] as const,dependency={schemaVersion:'14B.external-release-dependency.1' as const,phase:'controller-binding' as const,
    installedTemplateHash:releaseHash('installed'),readbackHash:releaseHash('readback'),approvalEvidenceHash:releaseHash('approval')};
  for(const externalDependencies of [{},{'controller-binding':dependency,'upstream-iam':{...dependency,phase:'upstream-iam' as const},
    validator:{...dependency,phase:'validator' as const}}]){
    const f=fixture();await assert.rejects(progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
      phases,externalDependencies} as any));assert.deepEqual(f.materialized,[]);assert.deepEqual(f.calls,[]);
  }
  const f=fixture(),upstream={...dependency,phase:'upstream-iam' as const};
  await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases,externalDependencies:{'controller-binding':dependency,'upstream-iam':upstream}});
  dependency.readbackHash=releaseHash('mutated');
  await assert.rejects(progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases,externalDependencies:{'controller-binding':dependency,'upstream-iam':upstream}}));
});
function historicalChain(){
  const plan=(phase:'validator'|'finalizer',baselineHash:string,templateHash:string,dependencyReceipts:Record<string,string>):ReleaseTransactionPlan=>({
    schemaVersion:'14B.adaptive-release-transaction.1',phase,stack:execution,approvalId:'OLDER-EXACT-APPROVAL',issuedAt:1,expiresAt:2,
    inputHash:releaseHash(phase+'-input'),templateHash,baselineHash,otherStackHash:releaseHash('control-before'),
    reviewedEffectsHash:releaseHash(phase+'-effects'),dependencyReceipts}),
  completion=(p:ReleaseTransactionPlan):ReleaseCompletion=>({at:2,templateHash:p.templateHash,otherStackHash:p.otherStackHash,planHash:releaseHash(p),
    qualifiedReadbackHash:releaseHash(p.phase+'-qualified'),retainedResourceReadbackHash:releaseHash(p.phase+'-retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'}),
  validatorPlan=plan('validator',releaseHash('execution-before'),releaseHash('validator-after'),{}),validatorCompletion=completion(validatorPlan),
  finalizerPlan=plan('finalizer',validatorPlan.templateHash,releaseHash('finalizer-after'),{validator:releaseHash(validatorCompletion)}),finalizerCompletion=completion(finalizerPlan),
  historicalDependencies={validator:{schemaVersion:'14B.historical-release-dependency.1' as const,phase:'validator' as const,plan:validatorPlan,completion:validatorCompletion},
    finalizer:{schemaVersion:'14B.historical-release-dependency.1' as const,phase:'finalizer' as const,plan:finalizerPlan,completion:finalizerCompletion}},
  external={schemaVersion:'14B.external-release-dependency.1' as const,phase:'finalizer' as const,installedTemplateHash:finalizerCompletion.templateHash,
    readbackHash:releaseHash({qualifiedReadbackHash:finalizerCompletion.qualifiedReadbackHash,retainedResourceReadbackHash:finalizerCompletion.retainedResourceReadbackHash}),
    approvalEvidenceHash:finalizerCompletion.planHash};
  return {historicalDependencies,external};
}
test('selected recovery exposes exact omitted history for read-only materialization but keeps the external dependency receipt',async()=>{
  const f=fixture(),h=historicalChain(),original=f.ports.materialize,seen:any[]=[];
  f.ports.materialize=async context=>{seen.push(context);return original(context);};
  const result=await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases:['companion'],externalDependencies:{finalizer:h.external},historicalDependencies:h.historicalDependencies});
  assert.equal(result.status,'group-deployment-verified');assert.equal(result.awsWrites,3);assert.equal(seen.length,1);
  assert.deepEqual(Object.keys(seen[0].historicalCompleted).sort(),['finalizer','validator']);
  assert.equal(f.plans.get('companion')!.dependencyReceipts.finalizer,releaseHash(h.external));
});
for(const fault of ['missing-validator','plan-hash','receipt-chain','external-readback'])test('historical recovery rejects '+fault+' before materialization or writes',async()=>{
  const f=fixture(),h=historicalChain(),history:any=structuredClone(h.historicalDependencies),external:any=structuredClone(h.external);
  if(fault==='missing-validator')delete history.validator;
  if(fault==='plan-hash')history.finalizer.completion.planHash=releaseHash('wrong');
  if(fault==='receipt-chain')history.finalizer.plan.dependencyReceipts.validator=releaseHash('wrong');
  if(fault==='external-readback')external.readbackHash=releaseHash('wrong');
  await assert.rejects(progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases:['companion'],externalDependencies:{finalizer:external},historicalDependencies:history}));
  assert.deepEqual(f.materialized,[]);assert.deepEqual(f.calls,[]);
});
test('nested historical recovery proves an ancestor adopted through an exact external receipt',async()=>{
  const f=fixture(),h=historicalChain(),finalizerExternal=structuredClone(h.external),finalizer=h.historicalDependencies.finalizer,
    companionPlan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'companion',stack:execution,
      approvalId:'OLDER-COMPANION-RECOVERY',issuedAt:3,expiresAt:4,inputHash:releaseHash('companion-input'),
      templateHash:releaseHash('companion-after'),baselineHash:finalizer.completion.templateHash,otherStackHash:finalizer.completion.otherStackHash,
      reviewedEffectsHash:releaseHash('companion-effects'),dependencyReceipts:{finalizer:releaseHash(finalizerExternal)}},
    companionCompletion:ReleaseCompletion={at:4,templateHash:companionPlan.templateHash,otherStackHash:companionPlan.otherStackHash,
      planHash:releaseHash(companionPlan),qualifiedReadbackHash:releaseHash('companion-qualified'),retainedResourceReadbackHash:releaseHash('companion-retained'),
      activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'},
    companionExternal={schemaVersion:'14B.external-release-dependency.1' as const,phase:'companion' as const,installedTemplateHash:companionCompletion.templateHash,
      readbackHash:releaseHash({qualifiedReadbackHash:companionCompletion.qualifiedReadbackHash,retainedResourceReadbackHash:companionCompletion.retainedResourceReadbackHash}),
      approvalEvidenceHash:companionCompletion.planHash},history:any={...h.historicalDependencies,
      companion:{schemaVersion:'14B.historical-release-dependency.1',phase:'companion',plan:companionPlan,completion:companionCompletion,
        adoptedDependencies:{finalizer:finalizerExternal}}};
  const result=await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases:['registered-upstream-hosts'],externalDependencies:{companion:companionExternal},historicalDependencies:history});
  assert.equal(result.status,'group-deployment-verified');assert.equal(result.awsWrites,3);
  for(const mutate of ['missing','wrong-hash','surplus'] as const){const next=fixture(),broken:any=structuredClone(history);
    if(mutate==='missing')delete broken.companion.adoptedDependencies;
    if(mutate==='wrong-hash')broken.companion.adoptedDependencies.finalizer.readbackHash=releaseHash('wrong');
    if(mutate==='surplus')broken.finalizer.adoptedDependencies={validator:{...finalizerExternal,phase:'validator'}};
    await assert.rejects(progressAdaptiveReleaseGroup(next.group,next.journal,next.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
      phases:['registered-upstream-hosts'],externalDependencies:{companion:companionExternal},historicalDependencies:broken}));
    assert.deepEqual(next.materialized,[]);assert.deepEqual(next.calls,[]);
  }
});

function upstreamIamAdoptionFixture(){
  const phases=['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows'] as const,history:any={};
  let baseline=releaseHash('execution-before');
  for(const phase of phases){
    const dependencies=phase==='validator'?[]:phase==='finalizer'?['validator']:phase==='companion'?['finalizer']:
      phase==='registered-upstream-hosts'?['companion']:['registered-upstream-hosts'];
    const dependencyReceipts=Object.fromEntries(dependencies.map(dependency=>[dependency,releaseHash(history[dependency].completion)]));
    const plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase,stack:execution,
      approvalId:'OLDER-UPSTREAM-CHAIN',issuedAt:10,expiresAt:20,inputHash:releaseHash(phase+'-input'),templateHash:releaseHash(phase+'-after'),
      baselineHash:baseline,otherStackHash:releaseHash('control-before'),reviewedEffectsHash:releaseHash(phase+'-effects'),dependencyReceipts};
    const completion:ReleaseCompletion={at:20,templateHash:plan.templateHash,otherStackHash:plan.otherStackHash,planHash:releaseHash(plan),
      qualifiedReadbackHash:releaseHash(phase+'-qualified'),retainedResourceReadbackHash:releaseHash(phase+'-retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
    history[phase]={schemaVersion:'14B.historical-release-dependency.1',phase,plan,completion};baseline=plan.templateHash;
  }
  const predecessor=history['upstream-workflows'].completion as ReleaseCompletion,
    external={schemaVersion:'14B.external-release-dependency.1' as const,phase:'upstream-workflows' as const,installedTemplateHash:predecessor.templateHash,
      readbackHash:releaseHash({qualifiedReadbackHash:predecessor.qualifiedReadbackHash,retainedResourceReadbackHash:predecessor.retainedResourceReadbackHash}),
      approvalEvidenceHash:predecessor.planHash},priorPlan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-iam',stack:execution,
      approvalId:'EXPIRED-UPSTREAM-IAM-ADOPTION',issuedAt:100,expiresAt:800,inputHash:releaseHash('upstream-iam-input'),templateHash:releaseHash('upstream-iam-after'),
      baselineHash:releaseHash('execution-before'),otherStackHash:releaseHash('control-before'),reviewedEffectsHash:releaseHash('upstream-iam-effects'),
      dependencyReceipts:{'upstream-workflows':releaseHash(predecessor)}},priorHash=releaseHash(priorPlan),
    publicationIntent:ReleaseIntent={operation:'publish-template',planHash:priorHash,previousHash:priorPlan.templateHash},
    publicationAck:ReleaseEvidence={intentHash:releaseHash(publicationIntent),identityHash:releaseHash('publication-id'),proofHash:releaseHash('publication-proof')},
    createChangeSetIntent:ReleaseIntent={operation:'create-change-set',planHash:priorHash,previousHash:releaseHash(publicationAck)},
    createChangeSetAck:ReleaseEvidence={intentHash:releaseHash(createChangeSetIntent),identityHash:releaseHash('change-id'),proofHash:releaseHash('change-proof')},
    adoption:ReleaseInProgressAdoption={schemaVersion:'14B.in-progress-release-adoption.1',phase:'upstream-iam',priorPlan,publicationIntent,publicationAck,
      createChangeSetIntent,createChangeSetAck,pins:{priorPlanHash:priorHash,publicationIntentHash:releaseHash(publicationIntent),publicationAckHash:releaseHash(publicationAck),
        createChangeSetIntentHash:releaseHash(createChangeSetIntent),createChangeSetAckHash:releaseHash(createChangeSetAck),
        changeSetName:'step14b-upstream-iam-'+priorHash.slice(7,39),changeSetIdentityHash:createChangeSetAck.identityHash}};
  return{history,external,adoption};
}

test('adopted upstream-IAM preserves the exact historical completion receipt while proving its compact boundary',async()=>{
  const f=fixture(),a=upstreamIamAdoptionFixture(),seen:any[]=[],original=f.ports.materialize;f.ports.materialize=async context=>{seen.push(context);
    const prepared=await original(context);
    const plan:ReleaseTransactionPlan={...a.adoption.priorPlan,approvalId:context.group.approvalId,issuedAt:context.group.issuedAt,expiresAt:context.group.expiresAt,
      dependencyReceipts:structuredClone(context.dependencyReceipts)};f.plans.set(context.phase,plan);
    return{plan,ports:prepared.ports};};
  const result=await progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases:['upstream-iam'],externalDependencies:{'upstream-workflows':a.external},historicalDependencies:a.history,inProgressAdoptions:{'upstream-iam':a.adoption}});
  assert.equal(result.status,'group-deployment-verified');assert.equal(result.awsWrites,1);assert.equal(seen.length,1);
  assert.equal(seen[0].dependencyReceipts['upstream-workflows'],a.adoption.priorPlan.dependencyReceipts['upstream-workflows']);
  assert.notEqual(seen[0].dependencyReceipts['upstream-workflows'],releaseHash(a.external));
  assert(!f.calls.some(x=>x.endsWith('/publish')||x.endsWith('/create')));
});

for(const fault of ['compact-instead-of-history','changed-history','missing-history'] as const)test('adopted upstream-IAM rejects '+fault+' before materialization',async()=>{
  const f=fixture(),a=upstreamIamAdoptionFixture(),history:any=structuredClone(a.history),adoption:any=structuredClone(a.adoption);
  if(fault==='compact-instead-of-history')adoption.priorPlan.dependencyReceipts['upstream-workflows']=releaseHash(a.external);
  if(fault==='changed-history')history['upstream-workflows'].completion.qualifiedReadbackHash=releaseHash('changed');
  if(fault==='missing-history')delete history['upstream-workflows'];
  await assert.rejects(progressAdaptiveReleaseGroup(f.group,f.journal,f.ports,{mode:'execute',maximumPolls:3,intervalMilliseconds:1000,
    phases:['upstream-iam'],externalDependencies:{'upstream-workflows':a.external},historicalDependencies:history,inProgressAdoptions:{'upstream-iam':adoption}}));
  assert.deepEqual(f.materialized,[]);assert.deepEqual(f.calls,[]);
});
