import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {launchFixtureV2} from './scientific-launch-fixture-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {scientificOperatorPhasesV2,type ScientificOperatorPlanV2,type ScientificOperatorPortsV2} from '../lib/scientific-operator-sequence-v2.js';
import {ResearchFastPathMutationLog} from '../scripts/support/research-fast-path-mutation-log.js';
import {bindResearchFastPathOperatorApply,researchFastPathConcreteOperatorPorts,researchFastPathOperatorJournal} from '../lib/research-fast-path-operator-bridge.js';
import {inspectResearchFastPathPreparationReview,type ResearchFastPathPreparationReview} from '../lib/research-fast-path-timing.js';

const root=resolve(__dirname,'../../artifacts/research-fast-path/20261009-simplified-path');
function plan():ScientificOperatorPlanV2{
 const launch=launchFixtureV2().grant;launch.deadline=20000;launch.rateExpiry=50000;
 launch.observerPlan.rateId=launch.rateId;launch.observerPlan.rateValidUntil=50000;
 launch.otherServicesMicroUsd=450000;
 return {schema:'14B.operator-plan.1',executionName:'fast-path-test',
  reviewedCostEvidenceHash:'sha256:'+'c'.repeat(64),reviewedDeploymentEvidenceHash:'sha256:'+'d'.repeat(64),
  budget:{launch,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000,
   rates:{id:launch.rateId,validUntilEpochSeconds:50000,cpuMicroUsdPerSecond:12,
    memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2},
   envelope:{version:'14B.campaign.2',region:'us-east-1',environment:'dev',maxTaskStarts:8,
    maxConcurrentTasks:2,maxExecutionStarts:3,vcpu:1,memoryGiB:2,stopGraceSeconds:30,
    overheadMicroUsd:900000,maximumMicroUsd:1000000,
    stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{imageDigest:'sha256:'+'a'.repeat(64),
      taskDeadlineSeconds:420}])) as any},
   validator:{functionArn:launch.controllerArn.replace('controller','validator'),codeHash:'sha256:'+'b'.repeat(64),
    scopeHash:'sha256:'+'c'.repeat(64),memoryMiB:2048,timeoutSeconds:60,billedInitAllowanceSeconds:30,
    rateId:launch.rateId,rateValidUntil:50000,microUsdPerGiBSecond:20,microUsdPerRequest:1,
    otherOverheadMicroUsd:850000,finalizer:{functionArn:launch.controllerArn.replace('controller:1','finalizer:2'),
      memoryMiB:512,timeoutSeconds:120,billedInitAllowanceSeconds:30,maxInvocations:12,
      workerWindowSeconds:510,dispatchSlackSeconds:30,validationAndCommitMarginSeconds:30}}}};
}

test('one ledger drives existing four operator phases and adopts terminal result after expiry',async()=>{
 const directory=mkdtempSync(join(root,'operator-bridge-test-')),p=plan(),writes:string[]=[],reads:string[]=[];
 const ports:ScientificOperatorPortsV2={preflight:async()=>{},mutate:async(_,phase)=>{writes.push(phase);},
  verify:async(_,phase)=>{reads.push(phase);}};
 try{
  const initial=new ResearchFastPathMutationLog(directory,p.budget.launch.campaignId);initial.beginSession();
  try{const bridge=researchFastPathOperatorJournal(p,initial,ports,()=>100);
   assert.equal((await bridge.run()).submitted,true);
   assert.deepEqual(writes,[...scientificOperatorPhasesV2]);
  }finally{initial.endSession();}
  const resumed=new ResearchFastPathMutationLog(directory,p.budget.launch.campaignId);resumed.beginSession();
  try{const bridge=researchFastPathOperatorJournal(p,resumed,ports,()=>30000);
   const result=await bridge.run();assert('adoptedAfterReadback' in result&&result.adoptedAfterReadback);
   assert.deepEqual(writes,[...scientificOperatorPhasesV2],'completed funding or StartExecution repeated');
   assert.equal(reads.length,8,'all four exact readbacks must repeat after restart');
  }finally{resumed.endSession();}
 }finally{assert(directory.startsWith(root+'\\')||directory.startsWith(root+'/'));rmSync(directory,{recursive:true});}
});

test('lost funding response leaves one unresolved intent and fences parent start',async()=>{
 const directory=mkdtempSync(join(root,'operator-bridge-test-')),p=plan(),writes:string[]=[];
 const ports:ScientificOperatorPortsV2={preflight:async()=>{},mutate:async(_,phase)=>{
  writes.push(phase);if(phase==='fund-launch')throw Error('unknown funding outcome');},verify:async()=>{}};
 try{
  const log=new ResearchFastPathMutationLog(directory,p.budget.launch.campaignId);log.beginSession();
  try{const bridge=researchFastPathOperatorJournal(p,log,ports,()=>100);
   await assert.rejects(bridge.run(),/unknown funding outcome/);
   await assert.rejects(bridge.run(),/reconciliation required/);
   assert.deepEqual(writes,['register','fund-validator-observer','fund-launch']);
   assert.equal(log.status({operationId:'start-parent',
    target:'arn:aws:states:us-east-1:000000000000:stateMachine:adaptive-rho-dev-scientific-v2',
    requestHash:'sha256:'+'a'.repeat(64)}),'absent');
  }finally{log.endSession();}
 }finally{assert(directory.startsWith(root+'\\')||directory.startsWith(root+'/'));rmSync(directory,{recursive:true});}
});

test('fresh apply binds every operator deadline and rate consumer before mutation',async()=>{
 const directory=mkdtempSync(join(root,'operator-bridge-test-')),p=plan(),now=100;
 const deadline=20000,rateExpiry=20500;
 p.budget.launch.rateExpiry=rateExpiry;
 p.budget.launch.observerPlan.rateValidUntil=rateExpiry;
 p.budget.validator.rateValidUntil=rateExpiry;
 p.budget.rates.validUntilEpochSeconds=rateExpiry;
 const h=(value:string)=>`sha256:${value.repeat(64)}`;
 const preparation:ResearchFastPathPreparationReview={schema:'research-fast-path-preparation.1',
  campaignId:p.budget.launch.campaignId,configurationHash:p.budget.launch.configurationHash,
  sourceInventoryHash:h('a'),protocolHash:h('b'),workflowDefinitionHash:h('c'),
  maximumReservationMicroUsd:1000000,maximumWindowSeconds:30000,
  minimumAdmissionRemainingSeconds:7200,reviewedRuntimeSeconds:7200,reviewedDrainSeconds:1800};
 const preparationHash=inspectResearchFastPathPreparationReview(preparation).reviewHash;
 const evidence={preflightObservedAt:now,preflightEvidenceHash:h('d'),rateExpiry,
  rateEvidenceHash:h('e'),iamDateLessThan:new Date((deadline+1000)*1000).toISOString().replace('.000Z','Z')};
 const boundaries={capsuleWindowStart:now,capsuleDeadline:deadline,routingDeadline:deadline,
  routingRateExpiry:rateExpiry,deployedControllerWorkflowHash:h('c')};
 const ports:ScientificOperatorPortsV2={preflight:async()=>{},mutate:async()=>{throw Error('must not write');},verify:async()=>{}};
 try{
  const log=new ResearchFastPathMutationLog(directory,p.budget.launch.campaignId);log.beginSession();
  try{
   const base={preparation,preparationHash,evidence,now,windowSeconds:deadline-now,plan:p,boundaries};
   const bound=bindResearchFastPathOperatorApply(base,log,ports,()=>now);
   assert.equal(bound.window.deadline,deadline);assert.equal(bound.deploymentAuthorized,false);
   for(const field of ['capsuleDeadline','routingDeadline','routingRateExpiry','deployedControllerWorkflowHash'] as const){
    const altered=structuredClone(base);
    (altered.boundaries as any)[field]=field==='deployedControllerWorkflowHash'?h('f'):deadline+1;
    assert.throws(()=>bindResearchFastPathOperatorApply(altered,log,ports,()=>now),field);
   }
   const altered=structuredClone(base);altered.plan.budget.launch.deadline++;
   assert.throws(()=>bindResearchFastPathOperatorApply(altered,log,ports,()=>now),/deadline/);
  }finally{log.endSession();}
 }finally{assert(directory.startsWith(root+'\\')||directory.startsWith(root+'/'));rmSync(directory,{recursive:true});}
});

test('concrete bridge is inert at construction and delegates to existing production ports',()=>{
 let calls=0;
 const ports=researchFastPathConcreteOperatorPorts({clients:{ddb:{} as any,sfn:{} as any},
  signal:new AbortController().signal,read:async()=>{calls++;throw Error('unexpected AWS read');},
  inspectDeployment:async()=>{calls++;throw Error('unexpected deployment read');},
  costEvidence:{},clock:()=>100});
 assert.equal(typeof ports.preflight,'function');
 assert.equal(typeof ports.mutate,'function');
 assert.equal(typeof ports.verify,'function');
 assert.equal(calls,0);
});
