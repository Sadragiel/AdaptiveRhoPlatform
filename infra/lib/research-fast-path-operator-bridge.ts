/** The existing scientific operator sequence, preflight, SDK mutations and
 * exact readback verifier run against one campaign-scoped append-only ledger.
 * This module has no AWS client, credentials or default write port. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {executeScientificOperatorSequenceV2,identifyScientificOperatorPlanV2,inspectScientificOperatorPlanV2,
  scientificOperatorPhasesV2,type ScientificOperatorPlanV2,type ScientificOperatorPhaseV2,type ScientificOperatorPortsV2,
  type ScientificOperatorJournalV2} from './scientific-operator-sequence-v2.js';
import {ResearchFastPathMutationLog,type FastPathMutationIdentity} from '../scripts/support/research-fast-path-mutation-log.js';
import {materializeResearchFastPathApplyWindow,type ResearchFastPathPreparationReview,
  type ResearchFastPathApplyEvidence} from './research-fast-path-timing.js';
import {scientificOperatorMutationsV2} from './scientific-operator-mutations-v2.js';
import {scientificOperatorPreflightV2,type OperatorReadV2} from './scientific-operator-preflight-v2.js';
import {scientificOperatorVerificationV2} from './scientific-operator-verification-v2.js';
import {scientificRunCostV2} from './scientific-run-cost-v2.js';
import type {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import type {SFNClient} from '@aws-sdk/client-sfn';

const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
const table='adaptive-rho-dev-control-metadata';

/** Reuse the established production adapters. Client construction, AWS calls,
 * deployment inspection and cost evidence remain explicit caller duties. */
export function researchFastPathConcreteOperatorPorts(input:{
  clients:{ddb:DynamoDBDocumentClient;sfn:SFNClient};signal:AbortSignal;
  read:OperatorReadV2;
  inspectDeployment:(plan:ScientificOperatorPlanV2)=>Promise<void>;
  costEvidence:unknown;
  clock?:()=>number;
}):ScientificOperatorPortsV2{
  const clock=input.clock??(()=>Math.floor(Date.now()/1000));
  const verify=scientificOperatorVerificationV2(input.clients,input.signal,clock);
  const preflight=scientificOperatorPreflightV2(input.read,input.inspectDeployment,
    verify,input.costEvidence,clock,scientificRunCostV2);
  return {preflight:async(plan,phase)=>{await preflight(plan,phase);},
    mutate:scientificOperatorMutationsV2(input.clients,input.signal,clock),verify};
}
function identity(plan:ScientificOperatorPlanV2,planHash:string,phase:ScientificOperatorPhaseV2):FastPathMutationIdentity{
  const account=plan.budget.launch.controllerArn.split(':')[4];
  const target=phase==='start-parent'?
    `arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-v2`:
    `arn:aws:dynamodb:us-east-1:${account}:table/${table}`;
  return {operationId:phase,target,requestHash:hash({planHash,phase,target})};
}

/** Success hashes identify the exact phase predicate checked by the existing
 * readback verifier; they are not raw AWS response hashes or fabricated ACKs.
 * A restart re-runs that verifier before adopting a completed ledger record. */
export function researchFastPathOperatorJournal(
  plan:ScientificOperatorPlanV2,log:ResearchFastPathMutationLog,
  ports:ScientificOperatorPortsV2,clock=()=>Math.floor(Date.now()/1000),
){
  const identified=identifyScientificOperatorPlanV2(plan);
  assert.equal(log.campaignId,plan.budget.launch.campaignId,'operator campaign differs from mutation ledger');
  const approvedPlanHash=identified.planHash,verified=new Map<ScientificOperatorPhaseV2,string>();
  const id=(phase:ScientificOperatorPhaseV2)=>identity(plan,approvedPlanHash,phase);
  const journal:ScientificOperatorJournalV2={campaign:log.campaignId,planHash:approvedPlanHash,
    async status(phase){const state=log.status(id(phase));return state==='complete'?'verified':state==='unresolved'?'pending':'absent';},
    async claim(phase,at){log.claim(id(phase),at);},
    async acknowledge(phase,at){
      const observed=verified.get(phase);assert(observed,'exact readback verification required before acknowledgement');
      log.reconcileReadback(id(phase),at,observed,true);
    }};
  const wrapped:ScientificOperatorPortsV2={
    preflight:(p,phase)=>ports.preflight(p,phase),
    async mutate(p,phase){
      try{await ports.mutate(p,phase);}catch(error){log.recordResponse(id(phase),clock(),'UNKNOWN');throw error;}
      // Existing SDK mutation ports return no request ID. UNKNOWN is explicit;
      // only verified durable readback can complete the intent.
      log.recordResponse(id(phase),clock(),'UNKNOWN');
    },
    async verify(p,phase){
      await ports.verify(p,phase);
      const observed=hash({planHash:approvedPlanHash,phase,target:id(phase).target,
        exactReadbackPredicate:'scientific-operator-verification-v2'});
      if(log.status(id(phase))==='complete')
        assert.equal(log.completedReadbackHash(id(phase)),observed,'completed operator readback drift');
      else verified.set(phase,observed);
    },
  };
  const verifyCompleted=async()=>{
    for(const phase of scientificOperatorPhasesV2){
      assert.equal(await journal.status(phase),'verified',`operator phase requires reconciliation: ${phase}`);
      await wrapped.verify(plan,phase);
    }
    return {submitted:true,executionArn:identified.executionArn,scientificResultsVerified:false,
      adoptedAfterReadback:true as const};
  };
  return {journal,ports:wrapped,approvedPlanHash,verifyCompleted,
    async run(){
      const statuses=await Promise.all(scientificOperatorPhasesV2.map(phase=>journal.status(phase)));
      if(statuses.every(status=>status==='verified'))return verifyCompleted();
      return executeScientificOperatorSequenceV2(plan,approvedPlanHash,journal,wrapped,clock);
    }};
}

/** The untimed preparation review becomes a finite apply window only after a
 * fresh read-only preflight. All deadline consumers must be resolved before
 * the returned bridge can call a mutation port. The concrete caller must
 * still verify capsule/routing bytes and deployed workflow readback. */
export function bindResearchFastPathOperatorApply(input:{
  preparation:ResearchFastPathPreparationReview;preparationHash:string;
  evidence:ResearchFastPathApplyEvidence;now:number;windowSeconds:number;
  plan:ScientificOperatorPlanV2;
  boundaries:{capsuleWindowStart:number;capsuleDeadline:number;routingDeadline:number;
    routingRateExpiry:number;deployedControllerWorkflowHash:string};
},log:ResearchFastPathMutationLog,ports:ScientificOperatorPortsV2,
clock=()=>Math.floor(Date.now()/1000)){
  const w=materializeResearchFastPathApplyWindow(input.preparation,input.preparationHash,
    input.evidence,input.now,input.windowSeconds),p=input.plan,b=input.boundaries,g=p.budget.launch;
  assert.equal(g.campaignId,w.campaignId,'operator campaign differs from preparation');
  assert.equal(g.configurationHash,input.preparation.configurationHash,'operator configuration changed');
  assert.equal(b.deployedControllerWorkflowHash,w.unchangedWorkflowDefinitionHash,
    'deployed controller workflow semantics changed');
  assert.equal(b.capsuleWindowStart,w.issuedAt,'capsule window start differs from apply');
  for(const [name,value]of Object.entries({capsule:b.capsuleDeadline,routing:b.routingDeadline,
    operator:g.deadline}))assert.equal(value,w.deadline,`${name} deadline differs from apply`);
  for(const [name,value]of Object.entries({routing:b.routingRateExpiry,launch:g.rateExpiry,
    validator:p.budget.validator.rateValidUntil,observer:g.observerPlan.rateValidUntil,
    campaign:p.budget.rates.validUntilEpochSeconds}))
    assert.equal(value,w.rateExpiry,`${name} rate expiry differs from apply`);
  const review=inspectScientificOperatorPlanV2(p,input.now);
  assert(review.budget.campaignReservedMicroUsd<=w.unchangedMaximumReservationMicroUsd,
    'operator reservation exceeds reviewed maximum');
  assert.equal(log.campaignId,w.campaignId);
  return {window:w,operatorPlanHash:review.planHash,
    bridge:researchFastPathOperatorJournal(p,log,ports,clock),
    deploymentAuthorized:false as const};
}
