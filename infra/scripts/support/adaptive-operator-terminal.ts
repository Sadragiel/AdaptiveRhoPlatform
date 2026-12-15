/** Read-only proof of the adaptive branch of a completed scientific parent. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {parseAdaptiveCompletionBinding} from '../../lib/adaptive-scientific-completion.js';
import type {AdaptiveLaunchEnvelope} from '../../lib/adaptive-launch-coordinator.js';
import type {StageArtifactV2} from '../../lib/scientific-work-contract-v2.js';

export type TerminalRow={version:string;canonical:string;digest:string};
const hash=(raw:string)=>contentHash(Buffer.from(raw));
const parse=(row:TerminalRow,version:string)=>{
 assert.equal(row.version,version);
 assert.equal(hash(row.canonical),row.digest);
 return JSON.parse(row.canonical);
};

export function inspectAdaptiveOperatorTerminal(input:{
 envelope:Readonly<AdaptiveLaunchEnvelope>;
 executionArn:string; configurationHash:string; deadline:number; output:string;
 parentRevision:number; parentDigest:string;
 refs:readonly StageArtifactV2[];
 payloads:{execution:Buffer;reduction:Buffer};
 rows:{binding:TerminalRow;completion:TerminalRow;session:TerminalRow;callback:TerminalRow;start:TerminalRow;ack:TerminalRow};
 statesExited:readonly string[];
 controllers:readonly {executionArn:string;name:string;status:string;stateMachineVersionArn?:string}[];
}){
 const {envelope,executionArn,configurationHash,output,refs,payloads,rows,statesExited}=input;
 parse(rows.binding,'14B.adaptive-parent-binding.1');
 const binding=parseAdaptiveCompletionBinding(rows.binding.canonical);
 assert.equal(binding.executionEnvironment,'aws');
 assert.equal(binding.parentCampaign,envelope.profile.parentCampaign);
 assert.equal(binding.adaptiveCampaign,envelope.profile.adaptiveCampaign);
 assert.equal(binding.configurationHash,configurationHash);
 assert.equal(binding.deadline,input.deadline);
 assert.equal(binding.parentDigest,input.parentDigest);
 assert.equal(binding.parentRevision,input.parentRevision);
 assert.equal(binding.workflowExecutionArn,executionArn);
 assert.equal(binding.producerImageDigest,envelope.producerImageDigest);
 assert.equal(envelope.parentWorkflowExecutionArn,executionArn);
 assert.equal(envelope.configurationHash,configurationHash);
 const execution=refs.find(ref=>ref.stage==='execution'),reduction=refs.find(ref=>ref.stage==='reduction');
 assert(execution&&reduction);
 const completion=parse(rows.completion,'14B.adaptive-stage-pair.1');
 assert.equal(completion.schemaVersion,'14B.adaptive-stage-pair.1');
 assert.equal(completion.bindingHash,rows.binding.digest);
 assert.equal(completion.sessionHash,rows.session.digest);
 assert.deepEqual(completion.pair,{execution,reduction});
 assert.equal(completion.executionHash,contentHash(payloads.execution));
 assert.equal(completion.reductionHash,contentHash(payloads.reduction));
 const result=JSON.parse(output);
 assert.equal(result.experiment_id,binding.parentCampaign);
 assert.equal(result.configuration_hash,configurationHash);
 assert.deepEqual(result.results,Object.fromEntries(refs.map(ref=>[ref.stage,ref])));
 const callback=parse(rows.callback,'14B.scientific-callback.2');
 const callbackOutput=JSON.stringify({schemaVersion:'14B.adaptive-completion.1',experimentId:binding.parentCampaign,
  configurationHash,execution:completion.pair.execution,reduction:completion.pair.reduction,completionHash:rows.completion.digest});
 assert.deepEqual(callback,{protocol:'14B.adaptive-stage-pair.1',completionHash:rows.completion.digest,
  inputDigest:binding.inputDigest,workflowExecutionArn:executionArn,outputHash:hash(callbackOutput)});
 for(const state of ['DispatchExecution','VerifyAdaptivePair']){
  assert.equal(statesExited.filter(name=>name===state).length,1,`expected one successful ${state}`);
 }
 assert(statesExited.indexOf('DispatchExecution')<statesExited.indexOf('VerifyAdaptivePair'));
 const start=parse(rows.start,'14B.adaptive-controller-start.1');
 assert.equal(start.schemaVersion,'14B.adaptive-controller-start.1');
 assert.equal(start.workflowArn,envelope.controllerWorkflowArn);
 assert.equal(start.definitionHash,envelope.controllerWorkflowHash);
 assert.equal(start.parentInputDigest,binding.inputDigest);
 const ack=parse(rows.ack,'14B.adaptive-controller-start-ack.1');
 assert.deepEqual(ack,{schemaVersion:'14B.adaptive-controller-start-ack.1',startHash:rows.start.digest,executionArn:start.executionArn});
 const controllers=input.controllers.filter(item=>item.name===binding.adaptiveCampaign);
 assert.equal(controllers.length,1);
 assert.equal(controllers[0].executionArn,start.executionArn);
 assert.equal(controllers[0].stateMachineVersionArn,envelope.controllerWorkflowArn);
 assert.equal(controllers[0].status,'SUCCEEDED');
 const session=parse(rows.session,'14B.adaptive-store.1');
 assert.equal(session.Campaign.Boundary.Plan.CampaignId,binding.adaptiveCampaign);
 assert.equal(session.Cancelled,false);
 assert(session.Campaign.Starts.length>0&&session.Campaign.Starts.every((attempt:any)=>attempt.TaskStopped===true));
 const executionProof=JSON.parse(payloads.execution.toString('utf8'));
 const reductionProof=JSON.parse(payloads.reduction.toString('utf8'));
 assert.equal(executionProof.schemaVersion,'14B.adaptive-scientific-execution.1');
 assert.equal(reductionProof.schemaVersion,'14B.adaptive-scientific-reduction.1');
 assert.equal(executionProof.adaptiveCampaign,binding.adaptiveCampaign);
 assert.equal(executionProof.lineageHash,binding.lineageHash);
 assert.equal(executionProof.initialSessionHash,binding.initialSessionHash);
 assert.equal(executionProof.runtimeHash,binding.runtimeHash);
 assert.equal(executionProof.report.sessionHash,rows.session.digest);
 assert.equal(executionProof.report.status,'completed');
 assert.equal(executionProof.report.activeReservations,0);
 assert.equal(reductionProof.executionHash,completion.executionHash);
 assert.equal(reductionProof.adaptiveCampaign,binding.adaptiveCampaign);
 assert.equal(reductionProof.campaign,binding.parentCampaign);
 assert.equal(reductionProof.campaignConfigurationHash,configurationHash);
 assert.equal(reductionProof.activeReservations,0);
 assert(Array.isArray(executionProof.report.attempts));
 const tasks: {taskId:string;outcome:'completed'|'failed'}[]=executionProof.report.attempts.map((attempt:any)=>{
  assert(['completed','failed'].includes(attempt.outcome));
  assert(attempt.taskId.startsWith(envelope.profile.runtime.cluster.replace(':cluster/',':task/')+'/'));
  return {taskId:attempt.taskId,outcome:attempt.outcome};
 });
 assert.equal(tasks.length,session.Campaign.Starts.length);
 assert.equal(new Set(tasks.map(task=>task.taskId)).size,tasks.length);
 assert.deepEqual(tasks.map(task=>task.taskId).sort(),session.Tasks.map((task:any)=>task.TaskId).sort());
 assert(tasks.some(task=>task.outcome==='completed'));
 return {controllerExecutionArn:start.executionArn as string,controllerWorkflowArn:envelope.controllerWorkflowArn,
  completionHash:rows.completion.digest,sessionHash:rows.session.digest,callbackCount:1,tasks};
}
