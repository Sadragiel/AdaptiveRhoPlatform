import {contentHash} from './cloud-worker-contract.js';
import {reviewScientificBudgetCompositionV2} from './scientific-budget-composition-v2.js';
import {reviewScientificRegistrationWindowV2} from './scientific-registration-window-v2.js';

export const scientificOperatorPhasesV2=['register','fund-validator-observer','fund-launch','start-parent'] as const;
export type ScientificOperatorPhaseV2=typeof scientificOperatorPhasesV2[number];
export interface ScientificOperatorPlanV2 {
 schema:'14B.operator-plan.1';
 budget:Omit<Parameters<typeof reviewScientificBudgetCompositionV2>[0],'now'>;
 executionName:string;
 reviewedCostEvidenceHash:string;
 reviewedDeploymentEvidenceHash:string;
}
/** Reviewed evidence hashes are REFERENCES, not self-certifying cost evidence.
 * The concrete preflight must independently verify them before every write.
 * This module has no default AWS adapter, credentials or executable CLI. */
/** Identity-only inspection for readback after expiry. Never authorizes writes. */
export function identifyScientificOperatorPlanV2(plan:ScientificOperatorPlanV2){
 const p=structuredClone(plan),g=p.budget.launch;
 if(p.schema!=='14B.operator-plan.1'||!/^[A-Za-z0-9_-]{1,80}$/.test(p.executionName)
  ||![p.reviewedCostEvidenceHash,p.reviewedDeploymentEvidenceHash].every(h=>/^sha256:[a-f0-9]{64}$/.test(h)))throw Error('invalid operator plan');
 const account=g.controllerArn.split(':')[4];
 if(!/^\d{12}$/.test(account)||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(g.campaignId)||!/^sha256:[a-f0-9]{64}$/.test(g.configurationHash))throw Error('invalid operator identity');
 const stateMachineArn=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-v2`;
 const executionArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:${p.executionName}`;
 const input=JSON.stringify({schema_version:'2.0.0',experiment_id:g.campaignId,configuration_hash:g.configurationHash});
 return {plan:p,planHash:contentHash(Buffer.from(JSON.stringify(p))),stateMachineArn,executionArn,input};
}
export function scientificOperatorMinimumRemainingV2(campaignId:string){
 return campaignId.startsWith('v2-adaptive-e2e-')?3000
  :campaignId==='v2-adaptive-acceptance-20260917'?1800:7200;
}
export function scientificOperatorPlanMinimumRemainingV2(plan:ScientificOperatorPlanV2){
 // Technical E2E campaigns use the separately approved 3600-second runtime
 // window and must retain 3000 seconds before the first paid mutation. The
 // historical acceptance campaign keeps its narrower legacy margin; all
 // non-technical campaigns retain the historical two-hour margin.
 const baselineMinimum=scientificOperatorMinimumRemainingV2(plan.budget.launch.campaignId);
 const pilot=plan.budget.envelope.pilotTiming;
 return pilot?.version==='14B.pilot-timing.3'?Math.max(baselineMinimum,pilot.timing.parentSeconds+1200):baselineMinimum;
}
export function inspectScientificOperatorPlanV2(plan:ScientificOperatorPlanV2,now:number){
 const identity=identifyScientificOperatorPlanV2(plan);
 reviewScientificRegistrationWindowV2(now,identity.plan.budget.launch.deadline,scientificOperatorPlanMinimumRemainingV2(identity.plan));
 const budget=reviewScientificBudgetCompositionV2({...identity.plan.budget,now});
 return {...identity,budget};
}
export interface ScientificOperatorJournalV2 {
 readonly campaign:string;
 readonly planHash:string;
 status(phase:ScientificOperatorPhaseV2):Promise<'absent'|'pending'|'verified'>;
 claim(phase:ScientificOperatorPhaseV2,now:number):Promise<void>;
 acknowledge(phase:ScientificOperatorPhaseV2,now:number):Promise<void>;
}
export interface ScientificOperatorPortsV2 {
 /** Read-only: validate evidence bytes/hashes, active deployment, idle state,
  * funded prerequisites, permissions, SDK no-retry config, budget and stop path.
  * Must reject unpriced components or stale/mismatched evidence. */
 preflight(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2):Promise<void>;
 /** Bound adapter MUST map the four phases to register, fundValidatorGrant
  * (with observer), fundLaunchAdmission, and one StartExecution respectively.
  * NEVER call bindWorkflow: the parent's Begin gate owns that insert-only write. */
 mutate(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2):Promise<void>;
 /** Read-only exact durable-state verification. Lost reply is not permission
  * to resend a write. For start verify ARN/name/input, not just HTTP200. */
 verify(plan:ScientificOperatorPlanV2,phase:ScientificOperatorPhaseV2):Promise<void>;
}
/** Acknowledged phases resume; any pending/corrupt intent requires separate
 * read-only reconciliation. Explicit plan-hash approval precedes even preflight.
 * No retry, cancellation, deletion, refund, new campaign ID or replacement run. */
export async function executeScientificOperatorSequenceV2(plan:ScientificOperatorPlanV2,approvedPlanHash:string,
 journal:ScientificOperatorJournalV2,ports:ScientificOperatorPortsV2,clock=()=>Math.floor(Date.now()/1000)){
 const frozen=structuredClone(plan),initial=inspectScientificOperatorPlanV2(frozen,clock());
 if(approvedPlanHash!==initial.planHash||journal.planHash!==initial.planHash||journal.campaign!==frozen.budget.launch.campaignId)throw Error('exact operator plan approval/journal binding required');
 let gap=false;
 for(const phase of scientificOperatorPhasesV2){
  const status=await journal.status(phase);
  if(status==='pending')throw Error(`reconciliation required: ${phase}`);
  if(status==='absent')gap=true;
  else if(status!=='verified'||gap)throw Error('non-prefix operator journal; reconcile without mutation');
 }
 for(const phase of scientificOperatorPhasesV2){
  const status=await journal.status(phase);
  if(status==='pending')throw Error(`reconciliation required: ${phase}`);
  if(status==='verified'){await ports.verify(structuredClone(frozen),phase);continue;}
  inspectScientificOperatorPlanV2(frozen,clock());
  await ports.preflight(structuredClone(frozen),phase);
  inspectScientificOperatorPlanV2(frozen,clock());
  await journal.claim(phase,clock());
  inspectScientificOperatorPlanV2(frozen,clock());
  await ports.mutate(structuredClone(frozen),phase);
  await ports.verify(structuredClone(frozen),phase);
  await journal.acknowledge(phase,clock());
 }
 return {submitted:true,executionArn:initial.executionArn,scientificResultsVerified:false};
}
