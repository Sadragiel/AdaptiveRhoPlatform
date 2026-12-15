/** Final local materializer for a pilot operator packet. All values that only
 * exist after publication/deployment are inputs and are checked against the
 * resolved launch plan. This module has no AWS client and grants no authority. */
import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from './scientific-launch-plan-v2.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from './scientific-operator-sequence-v2.js';
import {pilotRunCostV1,pilotRunCostV2} from './pilot-run-cost.js';
import type {PilotCommissioningCostInputV2} from './pilot-commissioning-cost-v2.js';
import {assertScientificPilotTimingMatchV2} from './scientific-pilot-timing-v2.js';
import {scientificPilotParentDefinitionV2,projectScientificPilotLaunchV2,projectScientificPilotObserverV2}
 from './scientific-pilot-window-projection-v2.js';
import {finalizerCompanionDefinitionV2} from './scientific-finalizer-companion-v2.js';

import type {PilotLiveReadinessV2} from './scientific-pilot-live-qualification-v2.js';

const sha=/^sha256:[a-f0-9]{64}$/;
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));

export interface PilotDeploymentEvidenceV1 {
 schema:'14B.operator-deployment.1';
 functions:Record<string,unknown>[];
 templates:{ExecutionPlane:string;ControlPlane:string};
 workflows:Record<string,unknown>[];
 pilotReadiness?:PilotLiveReadinessV2;
}

interface PacketInput {
 account:string;launch:LaunchPlanV2;budget:ScientificOperatorPlanV2['budget'];
 deployment:PilotDeploymentEvidenceV1;
 executionName:string;now:number;
}

function resolvePacketLaunch(input: PacketInput){
 const i=structuredClone(input),launch=parseLaunchPlanV2(Buffer.from(JSON.stringify(i.launch)));
 assert.match(i.account,/^[0-9]{12}$/);assert.equal(launch.account,i.account);
 assert.match(i.executionName,/^pilot-[A-Za-z0-9_-]{1,73}$/);
 assert.equal(i.budget.launch.campaignId,launch.campaignId);
 assert.equal(i.budget.launch.configurationHash,launch.configurationHash);
 assert.equal(i.budget.launch.controllerArn.split(':')[4],i.account);
 const planBytes=Buffer.from(JSON.stringify(launch)),planHash=contentHash(planBytes);
 assert.equal(i.budget.launch.plan.sha256,planHash);assert.equal(i.budget.launch.plan.bytes,planBytes.length);
 assert.equal(i.budget.launch.plan.key,`scientific-v2/launch-plans/${launch.campaignId}/${planHash.slice(7)}.json`);
 assert(i.budget.launch.plan.version&&!['null','PENDING','UNPUBLISHED'].includes(i.budget.launch.plan.version));
 assert.equal(i.budget.envelope.maxTaskStarts,8);assert.equal(i.budget.envelope.maxConcurrentTasks,2);
 for(const stage of scientificStagesV2){
  assert.equal(i.budget.envelope.stages[stage].imageDigest,launch.stages[stage].imageDigest);
  assert.equal(i.budget.envelope.stages[stage].taskDeadlineSeconds,launch.stages[stage].workerSeconds);
 }
 assert.equal(i.deployment.schema,'14B.operator-deployment.1');
 assert(i.deployment.functions.length>=5&&i.deployment.workflows.length>=4);
 assert.match(i.deployment.templates.ExecutionPlane,sha);assert.match(i.deployment.templates.ControlPlane,sha);
 return launch;
}

export function buildPilotOperatorPacketV1(input:PacketInput & {pilotCostEstimate:unknown}){
 const i=structuredClone(input),launch=resolvePacketLaunch(i);
 assert(!launch.pilotTiming&&!i.budget.envelope.pilotTiming,'versioned pilot timing requires the commissioned packet');
 const cost=pilotRunCostV1(i.budget,i.pilotCostEstimate,i.now);
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:i.executionName,budget:i.budget,
  reviewedCostEvidenceHash:hash(cost),reviewedDeploymentEvidenceHash:hash(i.deployment)};
 const inspected=inspectScientificOperatorPlanV2(plan,i.now);
 return Object.freeze({schema:'14B.operator-packet.1' as const,plan,planHash:inspected.planHash,
  launch,cost,deployment:i.deployment,pilotCostEstimate:i.pilotCostEstimate,
  publicationResolved:true,deploymentResolved:true,financialPass:false,launchAuthorized:false});
}

/** Post-publication binder. The independent operator must still re-read cloud
 * evidence and qualify IAM, reservations, workloads and emergency stop. */
export function buildPilotOperatorPacketV2(input:PacketInput & {
 commissioning: { input:PilotCommissioningCostInputV2; frozenQuote:unknown; profileHash:string };
 dispatcherArn:string; companionArn:string; gateCodeSha256:string;
}){
 const i=structuredClone(input),launch=resolvePacketLaunch(i),g=i.budget.launch;
 assertScientificPilotTimingMatchV2(launch.pilotTiming,i.budget.envelope.pilotTiming,launch.campaignId,launch.configurationHash);
 assert(launch.pilotTiming?.version==='14B.pilot-timing.3');
 const timing=launch.pilotTiming.timing, account=i.account, lambda='arn:aws:lambda:us-east-1:'+account+':function:';
 const state='arn:aws:states:us-east-1:'+account+':stateMachine:';
 const gate=lambda+'adaptive-rho-dev-scientific-v2-gate';
 assert.match(i.dispatcherArn,new RegExp('^'+lambda+'adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]*$'));
 assert.match(i.companionArn,new RegExp('^'+state+'adaptive-rho-dev-scientific-finalizer-companion:[1-9][0-9]*$'));
 assert.match(i.gateCodeSha256,sha);
 const gates=i.deployment.functions.filter(f=>f.FunctionArn===gate);
 assert.equal(gates.length,1,'pilot gate code readback required');
 assert.equal(gates[0].Version,'$LATEST');
 assert.equal(gates[0].MemorySize,256);
 assert.equal(gates[0].Timeout,25);
 assert.equal(gates[0].CodeSha256,Buffer.from(i.gateCodeSha256.slice(7),'hex').toString('base64'));
 const validator=i.budget.validator;
 const specs=[
  [i.dispatcherArn,256,30],
  [g.controllerArn,2048,30],
  [g.observerPlan.functionArn,g.observerPlan.memoryMiB,g.observerPlan.timeoutSeconds],
  [validator.functionArn,validator.memoryMiB,validator.timeoutSeconds],
  [validator.finalizer.functionArn,validator.finalizer.memoryMiB,validator.finalizer.timeoutSeconds],
 ] as const;
 for(const [arn,memory,timeout] of specs){
  const entries=i.deployment.functions.filter(f=>f.FunctionArn===arn);
  assert.equal(entries.length,1,'qualified pilot function receipt missing or ambiguous');
  assert.equal(entries[0].MemorySize,memory);
  assert.equal(entries[0].Timeout,timeout);
  assert.equal(entries[0].Version,arn.split(':').at(-1));
 }
 const definitions=[
  [state+'adaptive-rho-dev-scientific-v2',scientificPilotParentDefinitionV2(i.dispatcherArn,gate,timing)],
  [g.workflowArn,projectScientificPilotLaunchV2(g.controllerArn,account,timing)],
  [g.observerPlan.workflowVersionArn,projectScientificPilotObserverV2(g.observerPlan.functionArn,account,timing)],
  [i.companionArn,finalizerCompanionDefinitionV2({campaignId:g.campaignId,
   configurationHash:g.configurationHash,functionArn:validator.finalizer.functionArn})],
 ] as const;
 for(const [arn,definition] of definitions){
  const entries=i.deployment.workflows.filter(w=>w.stateMachineArn===arn);
  assert.equal(entries.length,1,'qualified pilot workflow receipt missing or ambiguous');
  const readback=entries[0];
  assert.equal(readback.type,'STANDARD');
  const logging=readback.loggingConfiguration as {level?:string;includeExecutionData?:boolean;destinations?:unknown[]}|undefined;
  if(arn===definitions[0][0]&&logging?.level==='ERROR'){
   assert.deepEqual(logging,{
    level:'ERROR',includeExecutionData:false,destinations:[
     {cloudWatchLogsLogGroup:{logGroupArn:'arn:aws:logs:us-east-1:'+account+':log-group:/adaptive-rho/dev/scientific-v2-workflow:*'}}
    ]
   },'pilot workflow can expose callback tokens or has an unexpected log destination');
  }else{
   assert.equal(logging?.level,'OFF','pilot workflow can expose callback tokens');
   assert.notEqual(logging?.includeExecutionData,true,'pilot workflow can expose callback tokens');
   assert(!logging?.destinations?.length,'pilot workflow has an unexpected log destination');
  }
  assert.equal(typeof readback.definition,'string');
  assert.deepEqual(JSON.parse(readback.definition as string),definition,'pilot workflow definition differs from reviewed timing and pins');
 }
 const q=i.commissioning;
 const cost=pilotRunCostV2(i.budget,q.input,q.frozenQuote,q.profileHash,i.now);
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:i.executionName,budget:i.budget,
  reviewedCostEvidenceHash:hash(cost),reviewedDeploymentEvidenceHash:hash(i.deployment)};
 const inspected=inspectScientificOperatorPlanV2(plan,i.now);
 return Object.freeze({schema:'14B.operator-packet.2' as const,plan,planHash:inspected.planHash,
  launch,cost,deployment:i.deployment,commissioning:q,financialPass:false as const,launchAuthorized:false as const});
}
/** Reconstruct untrusted on-disk evidence with the same gate used to create it.
 * This is a local check, independent of the fresh AWS and spending gates. */
export function reviewPilotOperatorPacketV2(packet:ReturnType<typeof buildPilotOperatorPacketV2>,account:string,now:number){
 const functionPrefix='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-';
 const companionPrefix='arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-scientific-finalizer-companion:';
 const dispatchers=packet.deployment.functions.filter(f=>String(f.FunctionArn).startsWith(functionPrefix+'dispatcher:'));
 const gates=packet.deployment.functions.filter(f=>f.FunctionArn===functionPrefix+'v2-gate');
 const companions=packet.deployment.workflows.filter(w=>String(w.stateMachineArn).startsWith(companionPrefix));
 assert.equal(dispatchers.length,1,'exact pilot dispatcher receipt required');
 assert.equal(gates.length,1,'exact pilot gate receipt required');
 assert.equal(companions.length,1,'exact pilot companion receipt required');
 const code=gates[0].CodeSha256;
 assert(typeof code==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(code),'invalid gate code SHA-256 receipt');
 const reviewed=buildPilotOperatorPacketV2({account,launch:packet.launch,budget:packet.plan.budget,
  deployment:packet.deployment,executionName:packet.plan.executionName,now,commissioning:packet.commissioning,
  dispatcherArn:String(dispatchers[0].FunctionArn),companionArn:String(companions[0].stateMachineArn),
  gateCodeSha256:'sha256:'+Buffer.from(code,'base64').toString('hex')});
 assert.deepEqual(packet,reviewed,'commissioned pilot operator packet drift');
 return reviewed;
}
