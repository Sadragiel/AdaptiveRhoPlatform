import {reviewScientificBudgetCompositionV2} from './scientific-budget-composition-v2.js';
import {scientificPublicationVolumeV2,scientificWorkerIoComponentsV2,scientificWorkerHostVolumeV2,costMicroUsdV2} from './scientific-request-volume-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import type {ScientificOperatorPlanV2} from './scientific-operator-sequence-v2.js';

/** Operational estimate for ONE fixed technical smoke. Not an invoice ceiling
 * or proof that every AWS service delay is bounded. Assumptions are deliberately
 * returned as approval-visible data, not hidden behind an audit-complete flag. */
export function scientificRunCostV2(b:ScientificOperatorPlanV2['budget'],now:number){
 const c=reviewScientificBudgetCompositionV2({...b,now}),g=b.launch;
 // Identity is not run authority. Permit a fresh same-length campaign while
 // retaining the reviewed configuration, worker images and resource limits.
 // The exact operator approval/hash and live gates still authorize each run.
 const legacy=/^v2-[a-f0-9]{32}$/.test(g.campaignId)
  &&Object.entries(b.envelope.stages).every(([stage,value])=>value.imageDigest===(stage==='execution'
   ?'sha256:e881efa7af9bfdb9eb50b11508c999f6c547d7aa68ff0136839bae5aca8e67a1'
   :'sha256:bc18c6443d03f410e09de682934b1484be75e82f452747f33297363d255235a3'));
 const adaptiveAcceptance=/^v2-adaptive-(?:acceptance-[0-9]{8}|e2e-[0-9]{14})$/.test(g.campaignId)
  &&Object.entries(b.envelope.stages).every(([stage,value])=>value.imageDigest===(stage==='execution'
   ?'sha256:2817f74800b4bd46b1ebd4a40dfbef2a08b5a82c6c4130a53c4ee21aae3bbe5d'
   :'sha256:e60f95c8b859cb2b6b60ff86b3a0ed133b8a3a41ead552c4c10599df597df1c8'));
 if(!(legacy||adaptiveAcceptance)
  ||g.configurationHash!=='sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e'
  ||b.envelope.vcpu!==1||b.envelope.memoryGiB!==2||b.envelope.maxTaskStarts!==8
  ||b.envelope.maxConcurrentTasks!==2||b.envelope.maxExecutionStarts!==3
  ||Object.values(b.envelope.stages).some(s=>s.taskDeadlineSeconds!==420)
  ||now<1789430400||now>=b.rates.validUntilEpochSeconds)throw Error('cost worksheet outside reviewed technical smoke');
 const objects=Math.max(...scientificStagesV2.map(s=>scientificPublicationVolumeV2(g.campaignId,g.configurationHash,s).maximumObjects));
 const worker=scientificWorkerIoComponentsV2(g.campaignId,g.configurationHash,420),host=scientificWorkerHostVolumeV2(8,3);
 // Eight reservation readers, twelve finalizations, six validators, each
 // pessimistically traversing six full generic stage manifests. Validator's
 // actual64-file/16MB cap is tighter; retain this looser envelope.
 const derivedGets=worker.maximumS3GetAttempts+(8+12+6)*6*objects+48*4+384+55+objects+1024;
 const derivedPuts=worker.maximumS3PutAttempts+objects;
 if(derivedGets>200000||derivedPuts>8000)throw Error('request volume exceeds worksheet allowance');
 const lines=[
  {id:'workers',microUsd:c.workerReservedMicroUsd,basis:'8 starts, 510s lifecycle allowance, 1vCPU/2GiB/IPv4'},
  {id:'validator-finalizer',microUsd:c.validatorAndFinalizerMicroUsd,basis:'6 validator and12 finalizer invocations with init allowance'},
  {id:'observer',microUsd:c.observerMicroUsd,basis:'384 calls and1554 transitions; inside200000 allocation'},
  {id:'controller-launch',microUsd:c.controllerAndLaunchMicroUsd,basis:'55 calls and300 transitions; existing calculator'},
  {id:'s3-put',microUsd:costMicroUsdV2(8000,5000),basis:'8000 request allowance; derived '+derivedPuts},
  {id:'s3-get-head',microUsd:costMicroUsdV2(200000,400),basis:'200000 requests; derived traversal subtotal '+derivedGets},
  {id:'ddb-read',microUsd:costMicroUsdV2(500000,125),basis:'500000 billable RRUs, not API calls; operational allowance including control readers'},
  {id:'ddb-write',microUsd:costMicroUsdV2(40000,625),basis:'40000 billable WRUs incl transaction/condition-failure allowance; not40000 API calls'},
  {id:'s3-storage-month',microUsd:23000,basis:'1GB-month; current artifacts persist beyond this month'},
  {id:'ddb-storage-month',microUsd:5000,basis:'20MB-month at0.25USD/GB-month, includes item overhead allowance'},
  {id:'logs-ingest',microUsd:25000,basis:'50MB at0.50USD/GB; fixed application output plus platform/error allowance'},
  {id:'logs-store-query',microUsd:2000,basis:'rounded storage and one bounded diagnostic query allowance; no repeated whole-account scans'},
  {id:'egress',microUsd:90000,basis:'one download of at most1GB results at0.09USD/GB; no free-tier assumption'},
  {id:'kms',microUsd:6000,basis:'2000 symmetric requests at0.03USD/10000; artifact bucket uses SSE-S3'},
  {id:'sqs',microUsd:2000,basis:'5000 billable64KiB units at0.40USD/million'},
  {id:'parent-dispatcher-companion',microUsd:5589,basis:'existing recorded-template state/invocation audit'},
  {id:'contingency',microUsd:50000,basis:'operational uncertainty allowance; NOT a guarantee against indefinite service delay'},
 ];
 const otherServicesMicroUsd=lines.slice(4).reduce((n,l)=>n+l.microUsd,0);
 const estimatedMicroUsd=lines.reduce((n,l)=>n+l.microUsd,0);
 if(otherServicesMicroUsd>g.otherServicesMicroUsd||estimatedMicroUsd>c.campaignReservedMicroUsd)throw Error('cost worksheet exceeds reservation');
 return {schema:'14B.run-cost.2',campaign:g.campaignId,configurationHash:g.configurationHash,
  rateId:b.rates.id,rateExpiry:b.rates.validUntilEpochSeconds,lines,otherServicesMicroUsd,estimatedMicroUsd,
  reservedMicroUsd:c.campaignReservedMicroUsd,reserveHeadroomMicroUsd:c.campaignReservedMicroUsd-estimatedMicroUsd,
  derived:{s3Gets:derivedGets,s3Puts:derivedPuts,workerStrongGets:worker.maximumComponentStrongGets+host.maximumStrongGetAttempts},
  budgetEvidenceMaximumAgeSeconds:86400 as const,
  assumptions:['One approved technical smoke; no redrive or extra campaign.',
   'Approved24h budget-data age gate, explicitly part of exact-plan approval; default legacy gate remains6h.',
   'DynamoDB units, logs and contingency are conservative planning allowances, not enforced API-unit caps.',
   '510-second task lifecycle and Lambda initialization allowances are not AWS service latency guarantees.',
   'Stop on abnormal service failures; independent watchdog and operator stop rights must be verified.',
   'Current S3 artifacts have no automatic expiry; allow storage again in subsequent months.',
   'One full result download; repeated downloads/deployments and unrelated account activity are outside this run.',
   'No free tier, credits, refunds or tax discount in this run estimate. Tax/account background are separate.'],
  monthlyBackgroundAllowanceMicroUsd:5000000,monthlyTaxAndUncertaintyAllowanceMicroUsd:5000000,
  invoiceCeilingGuaranteed:false,launchAuthorized:false};
}
