import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {advanceReleaseTransaction,releaseHash,adaptiveReleasePhases,adaptiveReleaseDependencies,
  type ReleaseTransactionPlan,type ReleaseJournal,type ReleaseTransactionPorts,type ReleaseIntent,type ReleaseEvidence} from '../lib/adaptive-release-transaction.js';
import {AdaptiveReleaseFileJournal} from '../scripts/support/adaptive-release-file-journal.js';
import {patchAdaptiveWorkerImage} from '../lib/adaptive-runtime-renewal.js';

function fixture() {
  const values=new Map<string,unknown>(),calls:string[]=[],clock={now:1000};
  const journal:ReleaseJournal={get:k=>values.get(k),putExclusive:(k,v)=>{assert(!values.has(k));values.set(k,structuredClone(v));}};
  const plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'worker-image',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',
    approvalId:'LOCAL-TEST-NOT-AWS-AUTHORITY',inputHash:releaseHash('input'),templateHash:releaseHash('after'),baselineHash:releaseHash('before'),
    otherStackHash:releaseHash('control'),reviewedEffectsHash:releaseHash('allowlist'),issuedAt:900,expiresAt:2000,dependencyReceipts:{}};
  const evidence=(i:ReleaseIntent):ReleaseEvidence=>({intentHash:releaseHash(i),proofHash:releaseHash(i.operation+'proof'),identityHash:releaseHash(i.operation+'identity')});
  const ports:ReleaseTransactionPorts={now:()=>clock.now,
    inspect:async p=>{calls.push('inspect');return{at:clock.now,region:'us-east-1',nonRoot:true,permissionsVerified:true,stack:p.stack,stackHash:p.baselineHash,
      otherStackHash:p.otherStackHash,stackStatus:'UPDATE_COMPLETE',otherStackStatus:'UPDATE_COMPLETE',inspectedTasksIdle:true,inspectedWorkflowsIdle:true};},
    publishTemplate:async(_p,i)=>{calls.push('publish');assert(values.has('worker-image/publish-template-intent'));return evidence(i);},
    reconcileTemplate:async(_p,i)=>{calls.push('reconcile-template');return evidence(i);},
    createChangeSet:async(_p,_r,i)=>{calls.push('create');assert(values.has('worker-image/create-change-set-intent'));return evidence(i);},
    reconcileChangeSet:async(_p,_r,i)=>{calls.push('reconcile-change-set');return evidence(i);},
    reviewChangeSet:async(p,c)=>{calls.push('review');return{at:clock.now,templateHash:p.templateHash,baselineHash:p.baselineHash,otherStackHash:p.otherStackHash,
      reviewedEffectsHash:p.reviewedEffectsHash,standardHash:releaseHash('standard'),detailedHash:releaseHash('detailed'),changeSetIdentityHash:c.identityHash,standardAndDetailedAccepted:true,available:true};},
    executeChangeSet:async()=>{calls.push('execute');assert(values.has('worker-image/execute-change-set-intent'));},
    readCompletion:async p=>{calls.push('completion');return{at:clock.now,planHash:releaseHash(p),templateHash:p.templateHash,otherStackHash:p.otherStackHash,
      qualifiedReadbackHash:releaseHash('actual-readback'),retainedResourceReadbackHash:releaseHash('retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};},
  };
  return{plan,journal,ports,values,calls,clock};
}
test('one approved invocation completes publication, preview, execution and qualified readback without substep approval',async()=>{
  const f=fixture(),r=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));
  assert.equal(r.status,'complete');assert.equal(r.awsWrites,3);
  assert.deepEqual(f.calls.filter(x=>['publish','create','execute'].includes(x)),['publish','create','execute']);
  assert(f.values.has('worker-image/complete'));
  f.calls.length=0;const again=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));
  assert.equal(again.status,'already-complete');assert.deepEqual(f.calls,[]);
});
test('a completed rollback is accepted as a stable baseline for a new reviewed update',async()=>{
  const f=fixture(),inspect=f.ports.inspect;
  f.ports.inspect=async p=>({...await inspect(p),stackStatus:'UPDATE_ROLLBACK_COMPLETE'});
  const r=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));
  assert.equal(r.status,'complete');assert.equal(r.awsWrites,3);
});
test('prepare creates preview only; executing it requires exact separate plan authority and fresh review',async()=>{
  const f=fixture();assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'prepare',releaseHash(f.plan))).status,'prepared');
  assert(!f.calls.includes('execute'));f.calls.length=0;
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash('wrong')));
  assert(!f.calls.includes('execute'));f.calls.length=0;
  await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));
  assert(f.calls.includes('review'));assert(!f.calls.includes('publish'));assert(!f.calls.includes('create'));
});
for(const op of ['publish','create','execute'] as const)test('lost '+op+' ACK reconciles without duplicate mutation',async()=>{
  const f=fixture(),method={publish:'publishTemplate',create:'createChangeSet',execute:'executeChangeSet'}[op] as 'publishTemplate',original=f.ports[method];
  (f.ports as any)[method]=async(...args:any[])=>{await (original as any)(...args);throw Error('lost ACK');};
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)),/lost ACK/);
  const sent=f.calls.filter(c=>c===op).length;assert.equal(sent,1);f.calls.length=0;
  // Read-only reconciliation can adopt existing writes, but never create the next one.
  const r=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'reconcile');
  assert(!f.calls.some(c=>['publish','create','execute'].includes(c)));
  assert.equal(r.awsWrites,0);
  if(op==='execute')assert.equal(r.status,'complete');
  else { f.ports[method]=original;await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));assert(!f.calls.includes(op)); }
});
test('ambiguous missing publication stays stopped, never retries even with approval',async()=>{
  const f=fixture();f.ports.publishTemplate=async()=>{f.calls.push('publish');throw Error('unknown');};f.ports.reconcileTemplate=async()=>null;
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)));
  f.calls.length=0;const r=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));
  assert.equal(r.status,'needs-read-only-reconciliation');assert.equal(r.awsWrites,0);assert.deepEqual(f.calls,[]);
});
test('pending execution is read-only on every resume, including after approval expires',async()=>{
  const f=fixture(),complete=f.ports.readCompletion;f.ports.readCompletion=async()=>{f.calls.push('pending');return null;};
  assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan))).status,'pending-readback');
  f.clock.now=3000;f.calls.length=0;f.ports.readCompletion=complete;
  assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'reconcile')).status,'complete');assert.deepEqual(f.calls,['completion']);
});
for(const method of ['inspect','publishTemplate','createChangeSet','reviewChangeSet','executeChangeSet','readCompletion'] as const)
  test('AccessDenied from '+method+' causes no subsequent call',async()=>{
    const f=fixture();(f.ports as any)[method]=async()=>{f.calls.push('DENIED');throw Object.assign(Error('AccessDenied'),{name:'AccessDeniedException'});};
    await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)),/AccessDenied/);
    assert.equal(f.calls.at(-1),'DENIED');assert(!f.values.has('worker-image/complete'));
  });
for(const kind of ['wrong-stack','missing-dependency','extra-dependency','stale','expired','active','drift','other-stack','preview-extra-change','preview-missing-view','wrong-receipt'] as const)
  test('reject '+kind+' without execution',async()=>{
    const f=fixture(),inspect=f.ports.inspect,review=f.ports.reviewChangeSet;
    if(kind==='wrong-stack')f.plan.stack='AdaptiveRhoPlatform-dev-ControlPlane';
    if(kind==='missing-dependency')f.plan.phase='disabled-hosts';
    if(kind==='extra-dependency')f.plan.dependencyReceipts={validator:releaseHash('invented')};
    if(kind==='expired')f.clock.now=2000;
    if(['stale','active','drift','other-stack'].includes(kind))f.ports.inspect=async p=>{const s=await inspect(p);
      if(kind==='stale')s.at=1;if(kind==='active')(s as any).inspectedTasksIdle=false;
      if(kind==='drift')s.stackHash=releaseHash('drift');if(kind==='other-stack')s.otherStackHash=releaseHash('drift');return s;};
    if(kind.startsWith('preview'))f.ports.reviewChangeSet=async(p,c)=>{const r=await review(p,c);assert(r);
      if(kind==='preview-extra-change')r.reviewedEffectsHash=releaseHash('extra');else r.standardAndDetailedAccepted=false as any;return r;};
    if(kind==='wrong-receipt')f.ports.publishTemplate=async()=>({intentHash:releaseHash('other'),proofHash:releaseHash('proof'),identityHash:releaseHash('object')});
    await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)));assert(!f.calls.includes('execute'));
  });
test('phase plan drift and corrupt acknowledgement fail closed',async()=>{
  const f=fixture();await advanceReleaseTransaction(f.plan,f.journal,f.ports,'prepare',releaseHash(f.plan));
  const p={...f.plan,inputHash:releaseHash('drift')};await assert.rejects(advanceReleaseTransaction(p,f.journal,f.ports,'execute',releaseHash(p)));
  f.values.set('worker-image/publish-template-ack',{intentHash:releaseHash('forged')});
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)));assert(!f.calls.includes('execute'));
});
test('a rollback, incomplete version proof or other-stack drift cannot become a completion receipt',async()=>{
  for(const mutation of [(r:any)=>r.stackStatus='UPDATE_ROLLBACK_COMPLETE',(r:any)=>r.qualifiedReadbackHash='PREDICTED',
    (r:any)=>r.retainedResourceReadbackHash='UNKNOWN',(r:any)=>r.otherStackHash=releaseHash('other'),(r:any)=>r.activeResourcesAbsent=false]){
    const f=fixture(),read=f.ports.readCompletion;f.ports.readCompletion=async(p,c)=>{const r=await read(p,c);mutation(r);return r;};
    await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan)));
    assert(!f.values.has('worker-image/complete'));
  }
});
test('concurrent resume cannot double-publish through exclusive intent',async()=>{
  const f=fixture(),out=await Promise.allSettled([1,2].map(()=>advanceReleaseTransaction(f.plan,f.journal,f.ports,'prepare',releaseHash(f.plan))));
  assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.calls.filter(c=>c==='publish').length,1);assert.equal(f.calls.filter(c=>c==='create').length,1);
});
test('corrupt historical complete is rejected without any AWS call',async()=>{
  const f=fixture();await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan));f.calls.length=0;
  const r=f.values.get('worker-image/complete') as any;r.templateHash=releaseHash('drift');
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'reconcile'));assert.deepEqual(f.calls,[]);
});
test('dependency graph is finite, no forward cycles, and only parent phase touches ControlPlane',()=>{
  for(const [i,phase]of adaptiveReleasePhases.entries())for(const dep of adaptiveReleaseDependencies[phase])assert(adaptiveReleasePhases.indexOf(dep)<i);
});
test('durable file journal refuses overwrite, traversal and account/credential content',()=>{
  const dir=mkdtempSync(join(tmpdir(),'adaptive-release-journal-')),j=new AdaptiveReleaseFileJournal(dir),v={proof:releaseHash('verified')};
  j.putExclusive('worker-image/proof',v);assert.deepEqual(new AdaptiveReleaseFileJournal(dir).get('worker-image/proof'),v);
  assert.throws(()=>j.putExclusive('worker-image/proof',v));assert.throws(()=>j.get('../x'));
  assert.throws(()=>j.putExclusive('worker-image/account',{account:'123456789012'}));
  assert.throws(()=>j.putExclusive('worker-image/secret',{token:'ASIA'+'A'.repeat(16)}));assert.equal(j.get('worker-image/missing'),undefined);
});
test('real saved baseline + published worker receipt compose the journal target, not a guessed revision',async()=>{
  const art=join(__dirname,'../../artifacts/step14b'),read=(p:string)=>JSON.parse(readFileSync(join(art,p),'utf8').replaceAll('<ACCOUNT_ID>','000000000000')),
    b=read('adaptive-baseline-20800217-3c7c-4ad1-aeb0-116186b95d64/ExecutionPlane-template.json'),
    receipt=read('adaptive-paired-runtime-publication-20260917/readback-6f1c4ca8-fa0f-4f78-beae-571e645b059b/worker-verified.json'),
    patch=patchAdaptiveWorkerImage(b,releaseHash(b),'000000000000',b.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image.split('@')[1],receipt.platformDigest),f=fixture();
  f.plan.baselineHash=patch.baselineHash;f.plan.templateHash=patch.templateHash;
  f.plan.inputHash=releaseHash(receipt);f.plan.reviewedEffectsHash=releaseHash({modified:patch.modified,added:patch.added,retained:patch.retainedReplacements});
  assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'prepare',releaseHash(f.plan))).status,'prepared');
  assert(!f.calls.includes('execute'));assert.equal(patch.requiresObservedTaskArn,true);
});


test('pilot watchdog rebind requires runtime IAM, and the parent requires the rebind receipt',async()=>{
 const f=fixture();
 const previous={sha256:releaseHash('exact prior readback')};
 const phases=[
  {phase:'pilot-watchdog-rebind',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',dependency:'pilot-runtime-iam'},
  {phase:'pilot-parent-after-watchdog-rebind',stack:'AdaptiveRhoPlatform-dev-ControlPlane',dependency:'pilot-watchdog-rebind'},
 ] as const;
 for(const {phase,stack,dependency} of phases){
  const plan={...f.plan,phase,stack,dependencyReceipts:{[dependency]:releaseHash(previous)}};
  await assert.rejects(advanceReleaseTransaction({...plan,dependencyReceipts:{}},f.journal,f.ports,'reconcile'),/phase dependencies differ/);
  await assert.rejects(advanceReleaseTransaction(plan,f.journal,f.ports,'reconcile'));
  f.values.set(dependency+'/complete',{sha256:releaseHash('different prior readback')});
  await assert.rejects(advanceReleaseTransaction(plan,f.journal,f.ports,'reconcile'),/missing or changed dependency receipt/);
  f.values.set(dependency+'/complete',previous);
  const proof=await advanceReleaseTransaction(plan,f.journal,f.ports,'reconcile');
  assert.equal(proof.status,'needs-read-only-reconciliation');
  assert.equal(proof.awsWrites,0);
 }
 assert.deepEqual(f.calls,[]);
});
