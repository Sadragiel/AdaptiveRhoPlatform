/** Resumable deployment protocol, NOT an AWS entry point or grant of authority.
 * Cloud ports must independently enforce credentials, exact service scope and
 * their own zero-retry rule. Durable intent is committed before every write;
 * reconciliation never sends the ambiguous write a second time. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

export const adaptiveReleasePhases = [
  'worker-image', 'disabled-hosts', 'validator', 'finalizer', 'companion',
  'registered-upstream-hosts', 'upstream-workflows', 'upstream-iam',
  'controller-binding', 'launch-binding', 'execution-cutover', 'parent-cutover', 'upstream-activation',
] as const;
export type ReleasePhase = typeof adaptiveReleasePhases[number];
const pilotReleaseDependencies={
  'pilot-retain':[], 'pilot-runtime':['pilot-retain'], 'pilot-validator':['pilot-runtime'],
  'pilot-finalizer':['pilot-validator'], 'pilot-finalizer-asset-recovery':['pilot-validator'],
  'pilot-companion':['pilot-finalizer'],
  'pilot-hosts':['pilot-companion'], 'pilot-workflows':['pilot-hosts'],
  'pilot-runtime-iam':['pilot-workflows'], 'pilot-watchdog':['pilot-runtime-iam'], 'pilot-parent':['pilot-watchdog'],
  'pilot-watchdog-binding-recovery':['pilot-watchdog'], 'pilot-parent-after-watchdog-recovery':['pilot-watchdog-binding-recovery'],
  'pilot-watchdog-rebind':['pilot-runtime-iam'], 'pilot-parent-after-watchdog-rebind':['pilot-watchdog-rebind'],
} as const;
type PilotReleasePhase = keyof typeof pilotReleaseDependencies;
export type CfnReleasePhase = ReleasePhase | PilotReleasePhase;
export const adaptiveReleaseDependencies: Record<ReleasePhase, readonly ReleasePhase[]> = {
  'worker-image': [], 'disabled-hosts': ['worker-image'], validator: [], finalizer: ['validator'], companion: ['finalizer'],
  'registered-upstream-hosts': ['companion'], 'upstream-workflows': ['registered-upstream-hosts'], 'upstream-iam': ['upstream-workflows'],
  'controller-binding': ['disabled-hosts'], 'launch-binding': ['controller-binding','upstream-iam'],
  'execution-cutover': ['launch-binding'], 'parent-cutover': ['execution-cutover'], 'upstream-activation': ['parent-cutover'],
};
export type ReleaseStack = 'AdaptiveRhoPlatform-dev-ExecutionPlane' | 'AdaptiveRhoPlatform-dev-ControlPlane';
export const releaseHash = (v: unknown) => contentHash(Buffer.from(JSON.stringify(v)));
const digest = (v: string) => { assert.equal(typeof v, 'string'); assert.equal(v.length, 71); assert.match(v, /^sha256:[a-f0-9]{64}$/); };
const integer = (v: number) => assert(Number.isSafeInteger(v) && v >= 0);

export interface ReleaseTransactionPlan<Phase extends CfnReleasePhase = ReleasePhase> {
  schemaVersion: '14B.adaptive-release-transaction.1';
  phase: Phase; stack: ReleaseStack; approvalId: string;
  /** Includes frozen publication inventory, exact composer/source hashes and
   * earlier qualified readbacks. Never derive this from a boolean "verified". */
  inputHash: string; templateHash: string; baselineHash: string; otherStackHash: string;
  reviewedEffectsHash: string; issuedAt: number; expiresAt: number;
  dependencyReceipts: Record<string, string>;
}
export type ReleaseIntent = {operation: 'publish-template' | 'create-change-set' | 'execute-change-set'; planHash: string; previousHash: string};
export type ReleaseEvidence = {intentHash: string; proofHash: string; identityHash: string};
interface ReleaseInProgressAdoptionBase {
  priorPlan:ReleaseTransactionPlan;publicationIntent:ReleaseIntent;publicationAck:ReleaseEvidence;
  createChangeSetIntent:ReleaseIntent;createChangeSetAck:ReleaseEvidence;
  pins:{priorPlanHash:string;publicationIntentHash:string;publicationAckHash:string;
    createChangeSetIntentHash:string;createChangeSetAckHash:string;changeSetName:string;changeSetIdentityHash:string};
}
export type ReleaseInProgressAdoption = ReleaseInProgressAdoptionBase & (
  {schemaVersion:'14B.in-progress-release-adoption.1';phase:'upstream-iam'} |
  {schemaVersion:'14B.review-only-in-progress-release-adoption.1';phase:'upstream-activation';reviewOnly:{
    diagnosticEvidenceHash:string;priorReviewedEffectsHash:string;renewedReviewedEffectsHash:string}}
);
export interface ReleaseSnapshot {
  at: number; region: 'us-east-1'; nonRoot: true; permissionsVerified: true;
  stack: ReleaseStack; stackHash: string; otherStackHash: string;
  stackStatus: string; otherStackStatus: string; inspectedTasksIdle: true; inspectedWorkflowsIdle: true;
}
export interface ReleasePreview {
  at: number; templateHash: string; baselineHash: string; otherStackHash: string;
  reviewedEffectsHash: string; standardHash: string; detailedHash: string;
  changeSetIdentityHash: string; standardAndDetailedAccepted: true; available: true;
}
export type ReleaseCompletion = {
  at: number; templateHash: string; otherStackHash: string; planHash: string;
  qualifiedReadbackHash: string; retainedResourceReadbackHash: string;
  activeResourcesAbsent: true; stackStatus: 'UPDATE_COMPLETE';
};
/** putExclusive must be atomic, durable and refuse an existing or corrupt entry.
 * All records are pins/status, not credentials, account IDs or runtime tokens.
 * Evidence bytes are separately persisted by the adapter before it returns. */
export interface ReleaseJournal {get(key: string): unknown | undefined; putExclusive(key: string, value: unknown): void}
export interface ReleaseTransactionPorts<Phase extends CfnReleasePhase = ReleasePhase> {
  now(): number;
  inspect(plan: ReleaseTransactionPlan<Phase>): Promise<ReleaseSnapshot>;
  publishTemplate(plan: ReleaseTransactionPlan<Phase>, intent: ReleaseIntent): Promise<ReleaseEvidence>;
  reconcileTemplate(plan: ReleaseTransactionPlan<Phase>, intent: ReleaseIntent): Promise<ReleaseEvidence | null>;
  createChangeSet(plan: ReleaseTransactionPlan<Phase>, publication: ReleaseEvidence, intent: ReleaseIntent): Promise<ReleaseEvidence>;
  reconcileChangeSet(plan: ReleaseTransactionPlan<Phase>, publication: ReleaseEvidence, intent: ReleaseIntent): Promise<ReleaseEvidence | null>;
  /** Read-only proof that a previously published template and AVAILABLE change
   * set are exactly the immutable objects recorded by an expired transaction.
   * It cannot create, replace, execute or delete either object. */
  inspectAdoptedInProgress?(plan:ReleaseTransactionPlan<Phase>,adoption:ReleaseInProgressAdoption):Promise<{
    publication:ReleaseEvidence;changeSet:ReleaseEvidence}>;
  /** Must run a phase-specific full-template + BOTH CloudFormation-view reviewer.
   * Passing an arbitrary caller boolean is not an implementation of this port. */
  /** null is a CREATING change set, not a failed review or permission to resend. */
  reviewChangeSet(plan: ReleaseTransactionPlan<Phase>, changeSet: ReleaseEvidence, adoption?:ReleaseInProgressAdoption): Promise<ReleasePreview | null>;
  executeChangeSet(plan: ReleaseTransactionPlan<Phase>, changeSet: ReleaseEvidence, intent: ReleaseIntent, adoption?:ReleaseInProgressAdoption): Promise<void>;
  /** Read-only: null means still pending/unknown/failed, not permission to resend.
   * Must inspect actual stack events/status, then exact qualified configuration
   * and retained old versions/revisions through the phase-specific inspectors. */
  readCompletion(plan: ReleaseTransactionPlan<Phase>, changeSet: ReleaseEvidence): Promise<ReleaseCompletion | null>;
}

function validatePlan(p: ReleaseTransactionPlan<CfnReleasePhase>) {
  assert.equal(p.schemaVersion, '14B.adaptive-release-transaction.1');
  const pilotPhase=Object.hasOwn(pilotReleaseDependencies,p.phase);
  if(!pilotPhase)assert(adaptiveReleasePhases.includes(p.phase as ReleasePhase));
  assert.equal(p.stack, p.phase === 'parent-cutover' || p.phase === 'pilot-parent' || p.phase === 'pilot-parent-after-watchdog-recovery' || p.phase === 'pilot-parent-after-watchdog-rebind' ? 'AdaptiveRhoPlatform-dev-ControlPlane' : 'AdaptiveRhoPlatform-dev-ExecutionPlane');
  assert.match(p.approvalId, /^[A-Z][A-Z0-9-]{1,127}$/); assert(!/[\r\n]/.test(p.approvalId));
  for (const h of [p.inputHash, p.templateHash, p.baselineHash, p.otherStackHash, p.reviewedEffectsHash]) digest(h);
  assert.notEqual(p.templateHash, p.baselineHash); integer(p.issuedAt); integer(p.expiresAt);
  assert(p.expiresAt > p.issuedAt && p.expiresAt - p.issuedAt <= 86400);
  assert(p.dependencyReceipts && !Array.isArray(p.dependencyReceipts));
  const deps = Object.keys(p.dependencyReceipts).sort();
  const recoveredCompanion = p.phase === 'pilot-companion' && deps.length === 1 &&
    deps[0] === 'pilot-finalizer-asset-recovery';
  assert.deepEqual(deps, (recoveredCompanion ? ['pilot-finalizer-asset-recovery'] : pilotPhase?[...pilotReleaseDependencies[p.phase as PilotReleasePhase]].sort():[...adaptiveReleaseDependencies[p.phase as ReleasePhase]].sort()), 'phase dependencies differ');
  for (const [key, value] of Object.entries(p.dependencyReceipts)) { assert.match(key, /^[a-z][a-z0-9-]{0,79}$/); digest(value); }
  // Validate JSON shape as well as types: an extra field cannot smuggle another
  // stack/action into an adapter which mistakenly trusts a wider input object.
  assert.deepEqual(Object.keys(p).sort(), ['schemaVersion','phase','stack','approvalId','inputHash','templateHash','baselineHash',
    'otherStackHash','reviewedEffectsHash','issuedAt','expiresAt','dependencyReceipts'].sort());
}

const evidence=(value:ReleaseEvidence)=>{assert.deepEqual(Object.keys(value).sort(),['identityHash','intentHash','proofHash']);
  digest(value.identityHash);digest(value.intentHash);digest(value.proofHash);};
export function validateReleaseInProgressAdoption(plan:ReleaseTransactionPlan<CfnReleasePhase>,raw:ReleaseInProgressAdoption){
  validatePlan(plan);const a=structuredClone(raw),reviewOnly=a.schemaVersion==='14B.review-only-in-progress-release-adoption.1';
  assert.deepEqual(Object.keys(a).sort(),['schemaVersion','phase','priorPlan','publicationIntent','publicationAck','createChangeSetIntent','createChangeSetAck','pins',...(reviewOnly?['reviewOnly']:[])].sort());
  if(reviewOnly){assert.equal(a.phase,'upstream-activation');assert.deepEqual(Object.keys(a.reviewOnly).sort(),['diagnosticEvidenceHash','priorReviewedEffectsHash','renewedReviewedEffectsHash']);
    digest(a.reviewOnly.diagnosticEvidenceHash);digest(a.reviewOnly.priorReviewedEffectsHash);digest(a.reviewOnly.renewedReviewedEffectsHash);
  }else{assert.equal(a.schemaVersion,'14B.in-progress-release-adoption.1');assert.equal(a.phase,'upstream-iam');}
  assert.equal(plan.phase,a.phase);validatePlan(a.priorPlan);
  assert.equal(a.priorPlan.phase,a.phase);assert.notEqual(a.priorPlan.approvalId,plan.approvalId,'renewed approval ID required');assert(a.priorPlan.expiresAt<=plan.issuedAt,'prior approval must be expired before renewal');
  const stable=(p:ReleaseTransactionPlan<CfnReleasePhase>)=>{if(reviewOnly){const {approvalId:_approvalId,issuedAt:_issuedAt,expiresAt:_expiresAt,
      reviewedEffectsHash:_reviewedEffectsHash,...rest}=p;return rest;}
    const {approvalId:_approvalId,issuedAt:_issuedAt,expiresAt:_expiresAt,...rest}=p;return rest;};
  assert.deepEqual(stable(a.priorPlan),stable(plan),'adopted phase changed outside approval identity/window');
  if(reviewOnly){assert.equal(a.reviewOnly.priorReviewedEffectsHash,a.priorPlan.reviewedEffectsHash,'prior review hash changed');
    assert.equal(a.reviewOnly.renewedReviewedEffectsHash,plan.reviewedEffectsHash,'renewed review hash changed');
    assert.notEqual(a.reviewOnly.priorReviewedEffectsHash,a.reviewOnly.renewedReviewedEffectsHash,'review-only adoption requires a new review hash');}
  const priorPlanHash=releaseHash(a.priorPlan),publicationIntent:ReleaseIntent={operation:'publish-template',planHash:priorPlanHash,previousHash:a.priorPlan.templateHash};
  assert.deepEqual(a.publicationIntent,publicationIntent);evidence(a.publicationAck);assert.equal(a.publicationAck.intentHash,releaseHash(publicationIntent));
  const createIntent:ReleaseIntent={operation:'create-change-set',planHash:priorPlanHash,previousHash:releaseHash(a.publicationAck)};
  assert.deepEqual(a.createChangeSetIntent,createIntent);evidence(a.createChangeSetAck);assert.equal(a.createChangeSetAck.intentHash,releaseHash(createIntent));
  assert.deepEqual(Object.keys(a.pins).sort(),['priorPlanHash','publicationIntentHash','publicationAckHash','createChangeSetIntentHash','createChangeSetAckHash','changeSetName','changeSetIdentityHash'].sort());
  const expectedName='step14b-'+a.phase+'-'+priorPlanHash.slice(7,39);assert.equal(a.pins.changeSetName,expectedName);
  const expected={priorPlanHash,publicationIntentHash:releaseHash(a.publicationIntent),publicationAckHash:releaseHash(a.publicationAck),
    createChangeSetIntentHash:releaseHash(a.createChangeSetIntent),createChangeSetAckHash:releaseHash(a.createChangeSetAck),
    changeSetName:expectedName,changeSetIdentityHash:a.createChangeSetAck.identityHash};assert.deepEqual(a.pins,expected);
  return a;
}

/** One invocation progresses across all safe phases of ONE change set. It does
 * not sleep, delete, rollback, refresh an expiry or retry an AWS write. A group
 * orchestrator supplies the next plan only after exact prior-phase readback. */
export async function advanceReleaseTransaction<Phase extends CfnReleasePhase>(plan: ReleaseTransactionPlan<Phase>, journal: ReleaseJournal,
  ports: ReleaseTransactionPorts<Phase>, mode: 'prepare' | 'execute' | 'reconcile', authorizedPlanHash?: string, adoptionRaw?:ReleaseInProgressAdoption) {
  plan = structuredClone(plan); validatePlan(plan); assert(['prepare','execute','reconcile'].includes(mode));
  const pin = releaseHash(plan), prefix = plan.phase + '/', key = (s: string) => prefix + s;
  const put = (s: string, v: unknown) => journal.putExclusive(key(s), v);
  const get = (s: string): any => journal.get(key(s));
  const now = () => { const value = ports.now(); integer(value); return value; };
  const fresh = (at: number) => { integer(at); const time = now(); assert(at <= time && time - at <= 300, 'stale release observation'); };
  const writeAuthority = () => {
    assert.notEqual(mode, 'reconcile', 'reconcile mode cannot write AWS'); assert.equal(authorizedPlanHash, pin, 'exact plan approval required');
    const time = now(); assert(time >= plan.issuedAt && time < plan.expiresAt, 'release approval expired');
  };
  const recorded = get('plan');
  if (recorded) assert.deepEqual(recorded, plan, 'phase plan changed; new group required');
  else put('plan', plan);
  const savedAdoption=get('in-progress-adoption'),adoption=adoptionRaw?validateReleaseInProgressAdoption(plan,adoptionRaw):undefined;
  if(savedAdoption){assert(adoption,'durable in-progress adoption omitted on resume');assert.deepEqual(savedAdoption,adoption,'in-progress adoption changed');}
  else if(adoption)put('in-progress-adoption',adoption);
  for (const [dependency, receipt] of Object.entries(plan.dependencyReceipts))
    assert.equal(releaseHash(journal.get(dependency + '/complete')), receipt, 'missing or changed dependency receipt');
  const validateCompletion = (result: ReleaseCompletion, current: boolean) => {
    assert.deepEqual(Object.keys(result).sort(), ['at','templateHash','otherStackHash','planHash','qualifiedReadbackHash','retainedResourceReadbackHash','activeResourcesAbsent','stackStatus'].sort());
    integer(result.at);assert(result.at>=plan.issuedAt&&result.at<=now());if(current)fresh(result.at);
    assert.equal(result.planHash,pin);assert.equal(result.templateHash,plan.templateHash);assert.equal(result.otherStackHash,plan.otherStackHash);
    assert.equal(result.stackStatus,'UPDATE_COMPLETE');assert.equal(result.activeResourcesAbsent,true);
    digest(result.qualifiedReadbackHash);digest(result.retainedResourceReadbackHash);
  };
  const savedComplete = get('complete');
  if (savedComplete) { validateCompletion(savedComplete,false); return {status:'already-complete' as const, receipt:savedComplete, historical:true, awsWrites:0}; }
  let writes = 0;
  const checkEvidence = (v: ReleaseEvidence, intent: ReleaseIntent) => {
    assert(v); assert.deepEqual(Object.keys(v).sort(), ['identityHash','intentHash','proofHash']);
    assert.equal(v.intentHash, releaseHash(intent)); digest(v.proofHash); digest(v.identityHash); return v;
  };
  const before = async () => {
    const s = await ports.inspect(plan); fresh(s.at);
    assert.equal(s.region,'us-east-1'); assert.equal(s.nonRoot,true); assert.equal(s.permissionsVerified,true);
    assert.equal(s.stack,plan.stack); assert.equal(s.stackHash,plan.baselineHash); assert.equal(s.otherStackHash,plan.otherStackHash);
    // A previous, fully completed rollback is a stable CloudFormation baseline.
    // It is safe to start a new, independently reviewed UPDATE from that state;
    // in-progress or failed rollback states remain rejected.
    for (const state of [s.stackStatus,s.otherStackStatus])
      assert(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(state));
    assert.equal(s.inspectedTasksIdle,true); assert.equal(s.inspectedWorkflowsIdle,true);
  };
  const once = async (operation: ReleaseIntent['operation'], previousHash: string,
    write: (i: ReleaseIntent) => Promise<ReleaseEvidence>, read: (i: ReleaseIntent) => Promise<ReleaseEvidence | null>) => {
    const intent: ReleaseIntent = {operation,planHash:pin,previousHash}, previous = get(operation + '-intent'), ack = get(operation + '-ack');
    if (previous) assert.deepEqual(previous,intent,'intent drift');
    if (ack) { assert(previous,'ack without durable intent'); return checkEvidence(ack,intent); }
    if (previous) {
      const observed = await read(intent);
      if (!observed) return null; // No resend, even if a read says "not found".
      checkEvidence(observed,intent); put(operation + '-ack',observed); return observed;
    }
    if (mode === 'reconcile') return null;
    writeAuthority(); await before(); writeAuthority();
    put(operation + '-intent',intent); writes++;
    const result = checkEvidence(await write(intent),intent); put(operation + '-ack',result); return result;
  };
  const execution = get('execute-change-set-intent');
  let publication:ReleaseEvidence,change:ReleaseEvidence;
  if(adoption){
    assert(!get('publish-template-intent')&&!get('publish-template-ack')&&!get('create-change-set-intent')&&!get('create-change-set-ack'),
      'adopted operations must not be rewritten into the renewed intent chain');
    publication=adoption.publicationAck;change=adoption.createChangeSetAck;
    if(!execution){assert(ports.inspectAdoptedInProgress,'release port cannot inspect an adopted in-progress phase');
      const observed=await ports.inspectAdoptedInProgress(plan,adoption);assert.deepEqual(observed.publication,publication,'adopted publication differs from live object');
      assert.deepEqual(observed.changeSet,change,'adopted change set differs from live object');}
  }else{
    const found=await once('publish-template',plan.templateHash,i => ports.publishTemplate(plan,i),i => ports.reconcileTemplate(plan,i));
    if (!found) return {status:'needs-read-only-reconciliation' as const, operation:'publish-template',awsWrites:writes};publication=found;
    const created=await once('create-change-set',releaseHash(publication),i => ports.createChangeSet(plan,publication,i),i => ports.reconcileChangeSet(plan,publication,i));
    if (!created) return {status:'needs-read-only-reconciliation' as const, operation:'create-change-set',awsWrites:writes};change=created;
  }
  // Pending or lost execute ACK: NEVER require AVAILABLE again, and NEVER
  // re-execute. Read completion using the same persisted change-set identity.
  if (execution) {
    assert.equal(execution.operation,'execute-change-set'); assert.equal(execution.planHash,pin);
    const savedReview = get('review'); assert(savedReview); assert.equal(execution.previousHash,releaseHash(savedReview));
    assert.equal(savedReview.changeSetIdentityHash,change.identityHash);
  } else {
    await before(); const preview = await ports.reviewChangeSet(plan,change,adoption);
    if (!preview) return {status:'pending-change-set' as const,planHash:pin,awsWrites:writes};
    fresh(preview.at);
    assert.equal(preview.templateHash,plan.templateHash); assert.equal(preview.baselineHash,plan.baselineHash);
    assert.equal(preview.otherStackHash,plan.otherStackHash); assert.equal(preview.reviewedEffectsHash,plan.reviewedEffectsHash);
    assert.equal(preview.changeSetIdentityHash,change.identityHash); assert.equal(preview.standardAndDetailedAccepted,true); assert.equal(preview.available,true);
    digest(preview.standardHash); digest(preview.detailedHash);
    // The AWS preview may have different timestamps per inspection. Keep the
    // immutable scope hashes, not an ever-overwritten "latest review" file.
    const {at:_at,...scope} = preview, saved = get('review');
    if (saved) assert.deepEqual(saved,scope,'review changed'); else put('review',scope);
    if (mode !== 'execute') return {status:'prepared' as const,planHash:pin,changeSetIdentityHash:change.identityHash,awsWrites:writes};
    writeAuthority(); await before(); fresh(preview.at); writeAuthority();
    const intent: ReleaseIntent = {operation:'execute-change-set',planHash:pin,previousHash:releaseHash(scope)};
    put('execute-change-set-intent',intent); writes++;
    await ports.executeChangeSet(plan,change,intent,adoption);
    put('execute-change-set-ack',{intentHash:releaseHash(intent)});
  }
  const result = await ports.readCompletion(plan,change);
  if (!result) return {status:'pending-readback' as const,planHash:pin,awsWrites:writes};
  validateCompletion(result,true);
  put('complete',result); return {status:'complete' as const,receipt:result,awsWrites:writes};
}
