/** Durable, one-write auxiliary milestones which sit between reviewed
 * CloudFormation phases. They are part of the release, but never infer
 * deployment, funding or workload-launch authority from AWS credentials. */
import assert from 'node:assert/strict';
import {adaptiveReleaseDependencies,adaptiveReleasePhases,releaseHash,type ReleaseCompletion,type ReleaseJournal,type ReleasePhase} from './adaptive-release-transaction.js';

export const adaptiveReleaseAuxiliaryKinds=['scientific-launch-plan','launch-capsule','scientific-upstream-routing'] as const;
export type AdaptiveReleaseAuxiliaryKind=typeof adaptiveReleaseAuxiliaryKinds[number];
export type AdaptiveReleaseAuxiliaryBoundary=ReleasePhase|'release-baseline';
export interface AdaptiveReleaseAuxiliaryPlan {
  schemaVersion:'14B.adaptive-release-auxiliary.1';kind:AdaptiveReleaseAuxiliaryKind;approvalId:string;
  afterPhase:AdaptiveReleaseAuxiliaryBoundary;predecessorReceiptHash:string;payloadHash:string;identityHash:string;
  issuedAt:number;expiresAt:number;
}
export interface AdaptiveReleaseAuxiliaryReceipt {
  schemaVersion:'14B.adaptive-release-auxiliary-receipt.1';kind:AdaptiveReleaseAuxiliaryKind;
  planHash:string;payloadHash:string;identityHash:string;observedAt:number;
}
export interface AdaptiveReleaseAuxiliaryAdoption {
  schemaVersion:'14B.adaptive-release-auxiliary-adoption.1';
  plan:AdaptiveReleaseAuxiliaryPlan;receipt:AdaptiveReleaseAuxiliaryReceipt;
  historicalBaseline?:AdaptiveReleaseHistoricalBaseline;
}
export interface AdaptiveReleaseHistoricalBaseline {
  group:{schemaVersion:'14B.adaptive-release-group.1';approvalId:string;issuedAt:number;expiresAt:number;approvedInventoryHash:string;
    initialStackHashes:Record<'AdaptiveRhoPlatform-dev-ExecutionPlane'|'AdaptiveRhoPlatform-dev-ControlPlane',string>};
  selected:readonly ReleasePhase[];external:Record<string,never>;
}
export interface AdaptiveReleaseAuxiliaryPredecessor {
  location:'current'|'historical';receipt:ReleaseCompletion;
}
export interface AdaptiveReleaseAuxiliaryPorts {
  now():number;
  /** A matching existing immutable object/conditional row is success. null
   * means absent. Drift must throw rather than be represented as null. */
  inspect(plan:AdaptiveReleaseAuxiliaryPlan):Promise<AdaptiveReleaseAuxiliaryReceipt|null>;
  put(plan:AdaptiveReleaseAuxiliaryPlan):Promise<AdaptiveReleaseAuxiliaryReceipt>;
}
const digest=(v:unknown)=>{assert.equal(typeof v,'string');assert.match(v as string,/^sha256:[a-f0-9]{64}$/);};
function validatePlan(p:AdaptiveReleaseAuxiliaryPlan){
  assert.deepEqual(Object.keys(p).sort(),['schemaVersion','kind','approvalId','afterPhase','predecessorReceiptHash','payloadHash','identityHash','issuedAt','expiresAt'].sort());
  assert.equal(p.schemaVersion,'14B.adaptive-release-auxiliary.1');assert(adaptiveReleaseAuxiliaryKinds.includes(p.kind));
  assert.match(p.approvalId,/^[A-Z][A-Z0-9-]{1,127}$/);assert(!/[\r\n]/.test(p.approvalId));
  assert.equal(p.afterPhase,p.kind==='scientific-launch-plan'?'release-baseline':p.kind==='launch-capsule'?'controller-binding':'upstream-iam');
  for(const v of [p.predecessorReceiptHash,p.payloadHash,p.identityHash])digest(v);
  assert(Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.expiresAt>p.issuedAt&&p.expiresAt-p.issuedAt<=86400);
}
function validateReceipt(p:AdaptiveReleaseAuxiliaryPlan,r:AdaptiveReleaseAuxiliaryReceipt,now:number,current:boolean){
  assert.deepEqual(Object.keys(r).sort(),['schemaVersion','kind','planHash','payloadHash','identityHash','observedAt'].sort());
  assert.equal(r.schemaVersion,'14B.adaptive-release-auxiliary-receipt.1');assert.equal(r.kind,p.kind);assert.equal(r.planHash,releaseHash(p));
  assert.equal(r.payloadHash,p.payloadHash);assert.equal(r.identityHash,p.identityHash);assert(Number.isSafeInteger(r.observedAt)&&r.observedAt<=now);
  if(current)assert(now-r.observedAt<=300,'stale auxiliary observation');
  return r;
}
export function validateAdaptiveReleaseAuxiliaryAdoption(raw:AdaptiveReleaseAuxiliaryAdoption){
  const value=structuredClone(raw),optional=Object.prototype.hasOwnProperty.call(value,'historicalBaseline')?['historicalBaseline']:[];
  assert.deepEqual(Object.keys(value).sort(),['schemaVersion','plan','receipt',...optional].sort());
  assert.equal(value.schemaVersion,'14B.adaptive-release-auxiliary-adoption.1');validatePlan(value.plan);
  validateReceipt(value.plan,value.receipt,value.receipt.observedAt,false);
  if(value.historicalBaseline){assert.equal(value.plan.afterPhase,'release-baseline','historical baseline is only valid for the scientific launch plan');
    assert.equal(releaseHash(validateReleaseBaseline(value.historicalBaseline,value.plan)),value.plan.predecessorReceiptHash,'historical release baseline changed');}
  return value;
}
function validateCompletion(raw:ReleaseCompletion){
  const value=structuredClone(raw);
  assert(value&&typeof value==='object'&&!Array.isArray(value),'auxiliary predecessor missing');
  assert.deepEqual(Object.keys(value).sort(),['at','templateHash','otherStackHash','planHash','qualifiedReadbackHash','retainedResourceReadbackHash','activeResourcesAbsent','stackStatus'].sort(),
    'auxiliary predecessor shape changed');
  assert(Number.isSafeInteger(value.at)&&value.at>=0);for(const field of ['templateHash','otherStackHash','planHash','qualifiedReadbackHash','retainedResourceReadbackHash'] as const)digest(value[field]);
  assert.equal(value.activeResourcesAbsent,true);assert.equal(value.stackStatus,'UPDATE_COMPLETE');return value;
}
function verifyPredecessor(p:AdaptiveReleaseAuxiliaryPlan,journal:ReleaseJournal,raw?:AdaptiveReleaseAuxiliaryPredecessor){
  const durable=journal.get(p.afterPhase+'/complete');
  if(!raw){assert(durable,'auxiliary predecessor missing');assert.equal(releaseHash(durable),p.predecessorReceiptHash,'auxiliary predecessor changed');return;}
  assert.deepEqual(Object.keys(raw).sort(),['location','receipt']);assert(['current','historical'].includes(raw.location));
  const exact=validateCompletion(raw.receipt);assert.equal(releaseHash(exact),p.predecessorReceiptHash,'auxiliary exact predecessor changed');
  if(raw.location==='current'){assert.deepEqual(durable,exact,'current auxiliary predecessor changed');return;}
  if(!durable){const groupPlan=journal.get('group/plan') as any,history=groupPlan?.historical?.[p.afterPhase];
    assert(history&&history.plan&&history.completion,'historical auxiliary predecessor evidence missing');
    assert.deepEqual(history.completion,exact,'historical auxiliary predecessor completion changed');
    assert.equal(releaseHash(history.plan),exact.planHash,'historical auxiliary predecessor plan changed');
    return;
  }
  const expected={schemaVersion:'14B.external-release-dependency.1',phase:p.afterPhase,
    installedTemplateHash:exact.templateHash,
    readbackHash:releaseHash({qualifiedReadbackHash:exact.qualifiedReadbackHash,retainedResourceReadbackHash:exact.retainedResourceReadbackHash}),
    approvalEvidenceHash:exact.planHash};
  assert.deepEqual(durable,expected,'historical auxiliary predecessor link changed');
}
function validateReleaseBaseline(rawInput:unknown,p:AdaptiveReleaseAuxiliaryPlan):AdaptiveReleaseHistoricalBaseline{
  const raw=structuredClone(rawInput) as any;assert(raw&&typeof raw==='object'&&!Array.isArray(raw),'durable group plan missing');
  const optional=['historical','adoptions','auxiliaryAdoptions'].filter(key=>Object.prototype.hasOwnProperty.call(raw,key));
  assert.deepEqual(Object.keys(raw).sort(),['group','selected','external',...optional].sort(),'durable group plan shape changed');
  const group=raw.group;assert(group&&typeof group==='object'&&!Array.isArray(group));
  assert.deepEqual(Object.keys(group).sort(),['schemaVersion','approvalId','issuedAt','expiresAt','approvedInventoryHash','initialStackHashes'].sort());
  assert.equal(group.schemaVersion,'14B.adaptive-release-group.1');assert.equal(group.approvalId,p.approvalId,'durable group approval changed');
  assert.equal(group.issuedAt,p.issuedAt,'durable group issue time changed');assert.equal(group.expiresAt,p.expiresAt,'durable group expiry changed');
  digest(group.approvedInventoryHash);assert.deepEqual(Object.keys(group.initialStackHashes).sort(),['AdaptiveRhoPlatform-dev-ControlPlane','AdaptiveRhoPlatform-dev-ExecutionPlane']);
  for(const value of Object.values(group.initialStackHashes))digest(value);
  const selected=raw.selected;assert(Array.isArray(selected)&&selected.length>0&&new Set(selected).size===selected.length,'durable selected phases invalid');
  for(const phase of selected)assert(adaptiveReleasePhases.includes(phase as ReleasePhase),'durable selected phase unknown');
  assert.deepEqual([...selected].sort((a,b)=>adaptiveReleasePhases.indexOf(a)-adaptiveReleasePhases.indexOf(b)),selected,'durable selected phases changed');
  assert.deepEqual(selected,adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf(selected[0])),'durable selected phases are not an exact release suffix');
  const external=raw.external;assert(external&&typeof external==='object'&&!Array.isArray(external),'durable external dependencies invalid');
  const expectedExternal=new Set<ReleasePhase>();
  for(const phase of selected as ReleasePhase[])for(const dependency of adaptiveReleaseDependencies[phase])if(!selected.includes(dependency))expectedExternal.add(dependency);
  assert.deepEqual(Object.keys(external).sort(),[...expectedExternal].sort(),'durable external dependency set changed');
  for(const [phase,value] of Object.entries(external) as [ReleasePhase,any][]){
    assert(value&&typeof value==='object'&&!Array.isArray(value));
    assert.deepEqual(Object.keys(value).sort(),['schemaVersion','phase','installedTemplateHash','readbackHash','approvalEvidenceHash'].sort());
    assert.equal(value.schemaVersion,'14B.external-release-dependency.1');assert.equal(value.phase,phase);
    digest(value.installedTemplateHash);digest(value.readbackHash);digest(value.approvalEvidenceHash);
  }
  if('historical'in raw)assert(raw.historical&&typeof raw.historical==='object'&&!Array.isArray(raw.historical));
  if('adoptions'in raw)assert(raw.adoptions&&typeof raw.adoptions==='object'&&!Array.isArray(raw.adoptions));
  if('auxiliaryAdoptions'in raw)assert(raw.auxiliaryAdoptions&&typeof raw.auxiliaryAdoptions==='object'&&!Array.isArray(raw.auxiliaryAdoptions));
  if(expectedExternal.size){assert(raw.historical&&typeof raw.historical==='object','durable external dependencies require historical proof');
    for(const phase of expectedExternal){const boundary=external[phase],history=raw.historical[phase];assert(history&&history.completion,'durable external history missing: '+phase);
      assert.equal(boundary.installedTemplateHash,history.completion.templateHash,'durable external template changed: '+phase);
      assert.equal(boundary.approvalEvidenceHash,history.completion.planHash,'durable external approval evidence changed: '+phase);
      assert.equal(boundary.readbackHash,releaseHash({qualifiedReadbackHash:history.completion.qualifiedReadbackHash,
        retainedResourceReadbackHash:history.completion.retainedResourceReadbackHash}),'durable external readback changed: '+phase);}
  }
  return {group,selected:[...adaptiveReleasePhases],external:{}};
}
function normalizedReleaseBaseline(journal:ReleaseJournal,p:AdaptiveReleaseAuxiliaryPlan){
  return validateReleaseBaseline(journal.get('group/plan'),p);
}
export async function advanceAdaptiveReleaseAuxiliary(raw:AdaptiveReleaseAuxiliaryPlan,journal:ReleaseJournal,
 ports:AdaptiveReleaseAuxiliaryPorts,mode:'execute'|'reconcile',authorizedPlanHash?:string,predecessor?:AdaptiveReleaseAuxiliaryPredecessor){
  const p=structuredClone(raw);validatePlan(p);assert(['execute','reconcile'].includes(mode));const hash=releaseHash(p),prefix='auxiliary-'+p.kind+'/';
  const savedPlan=journal.get(prefix+'plan');if(savedPlan)assert.deepEqual(savedPlan,p,'auxiliary plan changed');else journal.putExclusive(prefix+'plan',p);
  if(p.afterPhase==='release-baseline')assert.equal(releaseHash(normalizedReleaseBaseline(journal,p)),p.predecessorReceiptHash,'auxiliary predecessor changed');
  else verifyPredecessor(p,journal,predecessor);
  const saved=journal.get(prefix+'complete') as AdaptiveReleaseAuxiliaryReceipt|undefined;
  if(saved){validateReceipt(p,saved,ports.now(),false);return {status:'already-complete' as const,receipt:saved,awsWrites:0};}
  const intent=journal.get(prefix+'put-intent');
  if(intent){assert.deepEqual(intent,{planHash:hash,payloadHash:p.payloadHash,identityHash:p.identityHash},'auxiliary intent changed');
    const found=await ports.inspect(p);if(!found)return {status:'needs-read-only-reconciliation' as const,awsWrites:0};
    validateReceipt(p,found,ports.now(),true);journal.putExclusive(prefix+'complete',found);return {status:'complete' as const,receipt:found,awsWrites:0};}
  const existing=await ports.inspect(p);if(existing){validateReceipt(p,existing,ports.now(),true);journal.putExclusive(prefix+'complete',existing);return {status:'complete' as const,receipt:existing,awsWrites:0};}
  if(mode==='reconcile')return {status:'absent' as const,awsWrites:0};
  assert.equal(authorizedPlanHash,hash,'exact auxiliary approval required');const now=ports.now();assert(now>=p.issuedAt&&now<p.expiresAt,'auxiliary approval expired');
  journal.putExclusive(prefix+'put-intent',{planHash:hash,payloadHash:p.payloadHash,identityHash:p.identityHash});
  const receipt=validateReceipt(p,await ports.put(p),ports.now(),true);journal.putExclusive(prefix+'complete',receipt);
  return {status:'complete' as const,receipt,awsWrites:1};
}
/** Adopt an exact immutable auxiliary effect completed by a prior bounded
 * transaction. This performs no inspect/put callback and writes no journal
 * record; the enclosing packet and group plan are the durable adoption pin. */
export function adoptAdaptiveReleaseAuxiliary(raw:AdaptiveReleaseAuxiliaryAdoption,journal:ReleaseJournal,
 recipe:Pick<AdaptiveReleaseAuxiliaryPlan,'payloadHash'|'identityHash'>,predecessor?:AdaptiveReleaseAuxiliaryPredecessor){
  const adoption=validateAdaptiveReleaseAuxiliaryAdoption(raw),p=adoption.plan;
  assert.equal(recipe.payloadHash,p.payloadHash,'adopted auxiliary payload changed');
  assert.equal(recipe.identityHash,p.identityHash,'adopted auxiliary identity changed');
  if(p.afterPhase==='release-baseline'){
    const baseline=adoption.historicalBaseline?validateReleaseBaseline(adoption.historicalBaseline,p):normalizedReleaseBaseline(journal,p);
    assert.equal(releaseHash(baseline),p.predecessorReceiptHash,'adopted auxiliary predecessor changed');
  }
  else verifyPredecessor(p,journal,predecessor);
  return structuredClone(adoption.receipt);
}
