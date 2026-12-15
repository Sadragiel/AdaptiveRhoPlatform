/** Offline engineering estimate; neither a grant nor a whole-account bill cap. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {scientificWorkflowDefinitionV2} from '../lib/scientific-workflow-definition-v2.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {allocateObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
import {estimateEnvelope} from '../lib/execution-envelope.js';

// Inspect every branch of these acyclic definitions, including Catch/Default.
// Fail closed if a future loop, retry or nested workflow invalidates this audit.
function longestPath(d:any):number {
  function visit(name:string,seen:Set<string>):number {
    assert(!seen.has(name),'unpriced workflow cycle');
    const s=d.States[name]; assert(s,'missing state');
    assert(!s.Retry&&!s.Branches&&!s.Iterator&&!s.ItemProcessor,'unpriced retry/nesting');
    const next=[s.Next,s.Default,...(s.Choices??[]).map((x:any)=>x.Next),...(s.Catch??[]).map((x:any)=>x.Next)].filter(Boolean);
    return 1+(next.length?Math.max(...next.map(n=>visit(n,new Set([...seen,name])))):0);
  }
  return visit(d.StartAt,new Set());
}
assert.throws(()=>longestPath({StartAt:'A',States:{A:{Next:'A'}}}));
assert.throws(()=>longestPath({StartAt:'A',States:{A:{Retry:[],End:true}}}));
const p=JSON.parse(readFileSync(resolve(__dirname,'../../docs/aws/step14b-observation-deployment-proposal.json'),'utf8'));
const account='000000000000', b=p.observer_budget;
const observer=allocateObserverBudgetV2({...b,
  functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:1`,
  workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:1`
},p.observer_available_micro_usd,b.rateValidUntil);
const queues=Object.fromEntries(scientificStagesV2.map(s=>[s,'fixture-'+s])) as Record<typeof scientificStagesV2[number],string>;
const parentTransitions=longestPath(scientificWorkflowDefinitionV2(queues,'fixture-gate'));
const companionTransitions=longestPath(finalizerCompanionDefinitionV2({campaignId:p.campaign_id,
 configurationHash:p.configuration_hash,functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:2`}));
assert.equal(parentTransitions,15); assert.equal(companionTransitions,4);
const lambda=(calls:number,memoryGiB:number,timeout:number,init:number)=>
 calls*(Math.ceil(memoryGiB*(timeout+init)*b.microUsdPerGiBSecond)+b.microUsdPerRequest);
const lineItems={observer:observer.reservedMicroUsd,
 dispatcher:lambda(6,0.25,30,30),validator:lambda(6,2,60,30),finalizer:lambda(12,0.5,120,30),
 parentTransitions:parentTransitions*b.microUsdPerTransition,
 companionTransitions:12*companionTransitions*b.microUsdPerTransition};
const scopedOverheadSubtotal=Object.values(lineItems).reduce((a,v)=>a+v,0);
assert.equal(scopedOverheadSubtotal,197433);
const compute=estimateEnvelope({version:'14A.1',region:'us-east-1',environment:'dev',imageDigest:'sha256:'+'0'.repeat(64),
 maxTaskStarts:8,maxConcurrentTasks:2,taskDeadlineSeconds:540,stopGraceSeconds:30,vcpu:1,memoryGiB:2,
 overheadMicroUsd:p.proposed_campaign_overhead_micro_usd,maximumMicroUsd:1_000_000},
 {id:'aws-public-20260915-rounded-upper',validUntilEpochSeconds:b.rateValidUntil,
 cpuMicroUsdPerSecond:12,memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2},Math.floor(Date.now()/1000));
console.log(JSON.stringify({localOnly:true,launchReady:false,units:'microUSD',lineItems,
 parentTransitions,companionTransitions,scopedOverheadSubtotal,
 unallocatedOverhead:p.proposed_campaign_overhead_micro_usd-scopedOverheadSubtotal,
 computeAllowance:compute.reservedMicroUsd-p.proposed_campaign_overhead_micro_usd,
 conditionalCampaignReserve:compute.reservedMicroUsd,
 exclusions:['gate/controller/watchdog Lambda and retries/rejected invocations','DynamoDB/SQS/S3/KMS requests',
 'logs/storage/retention/data transfer and existing infrastructure','service delays beyond configured timing allowances'],
 assumptions:['one admitted parent without redrive','at most 12 companion starts; rejected extra starts remain billable',
 '256MiB dispatcher with 30s timeout and 30s init allowance','630 billable seconds per Fargate start, not a measured maximum',
 'published rates rounded up; no discounts/free tier; no grant funding or runtime identity produced']},null,2));
