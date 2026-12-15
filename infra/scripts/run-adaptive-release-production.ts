/** Explicit production CLI for the hash-bound adaptive grouped release.
 * It never mints approval/readiness records and never accepts credentials,
 * arbitrary stack names, phases or callbacks from command-line arguments. */
import assert from 'node:assert/strict';
import {readFileSync,lstatSync} from 'node:fs';import {resolve,relative,isAbsolute} from 'node:path';
import {releaseHash,adaptiveReleasePhases,type ReleaseCompletion,type ReleaseEvidence,type ReleasePhase,type ReleaseTransactionPlan} from '../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseApprovalRecord} from '../lib/adaptive-release-approval.js';
import type {AdaptiveReleaseReadinessRecord} from '../lib/adaptive-release-readiness.js';
import {bindAdaptiveReleaseReadiness} from '../lib/adaptive-release-readiness.js';
import {runAdaptiveReleaseProduction} from './support/adaptive-release-production-runner.js';
import {adaptiveReleaseProductionCallLimit,createAdaptiveReleaseAwsSession} from './support/adaptive-release-aws-session.js';
import {AdaptiveReleaseFileJournal,AdaptiveReleaseEvidenceJournal} from './support/adaptive-release-file-journal.js';
import {AdaptiveReleaseInputStore} from './support/adaptive-release-input-store.js';
import {createAdaptiveReleaseProductionMilestones} from './support/adaptive-release-production-milestones.js';
import {readAdaptiveReleaseBaseline} from './support/adaptive-release-baseline.js';
import {readAdaptiveReleasePermissions} from './support/adaptive-release-permission-readback.js';
import type {LiveMaterializationView} from './support/adaptive-release-group-materializer.js';
import {hydrateAdaptiveReleaseProductionPins,validateAdaptiveReleaseExecutionPacket,type AdaptiveReleaseExecutionPacket as Packet} from './support/adaptive-release-execution-packet.js';
import {createAdaptiveReleasePhasePorts} from './support/adaptive-release-phase-factory.js';
import {createAdaptiveExecutionCutoverPorts,type ExecutionCutoverReleaseInput} from './support/adaptive-execution-cutover-ports.js';
import {createAdaptiveReleasePermissionGate} from './support/adaptive-release-permission-gate.js';
import {redactAdaptiveReleaseEvidence,restoreAdaptiveReleaseEvidence} from './support/adaptive-release-file-journal.js';
import {createAdaptiveReleaseMilestoneHistory} from './support/adaptive-release-milestone-history.js';

type Mode='plan'|'preflight'|'review'|'apply'|'resume'|'verify'|'recover-finalizer-evidence'|'recover-launch-binding-completion'|'recover-execution-cutover-completion';
const root=resolve(__dirname,'../..'),artifacts=resolve(root,'artifacts/pre-pilot');
function localPath(value:string){assert.equal(typeof value,'string');assert(!isAbsolute(value)&&!value.includes('\0'));const path=resolve(root,value),rel=relative(artifacts,path);assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel),'release state must stay under artifacts/pre-pilot');return path;}
function canonical(path:string,maximum=4_000_000){const full=localPath(path),info=lstatSync(full);assert(info.isFile()&&!info.isSymbolicLink()&&info.size>1&&info.size<=maximum);const raw=readFileSync(full,'utf8'),value=JSON.parse(raw);assert.equal(JSON.stringify(value)+'\n',raw,'input must be canonical JSON with one trailing newline');assert(!/(?:AKIA|ASIA)[A-Z0-9]{16}|"(?:SecretAccessKey|SessionToken|AccessKeyId)"/i.test(raw),'credential-like material refused');return value;}
async function main(){
  const [modeRaw,packetPath,approvalPath,readinessPath,...extra]=process.argv.slice(2),mode=modeRaw as Mode;
  assert(['plan','preflight','review','apply','resume','verify','recover-finalizer-evidence','recover-launch-binding-completion','recover-execution-cutover-completion'].includes(mode));assert.equal(extra.length,0);
  assert(packetPath&&approvalPath&&readinessPath,'usage: run-adaptive-release-production <plan|preflight|review|apply|resume|verify|recover-finalizer-evidence|recover-launch-binding-completion|recover-execution-cutover-completion> <packet.json> <approval.json> <readiness.json>');
  const packet=validateAdaptiveReleaseExecutionPacket(canonical(packetPath) as Packet),approval=canonical(approvalPath,65536) as AdaptiveReleaseApprovalRecord,
    readiness=canonical(readinessPath,65536) as AdaptiveReleaseReadinessRecord;
  assert.equal(packet.proposalManifestHash,approval.manifestHash);
  const directories={journalDirectory:localPath(packet.directories.journal),inputDirectory:localPath(packet.directories.inputs),evidenceDirectory:localPath(packet.directories.evidence)};
  if(mode==='plan'||mode==='review'){console.log(JSON.stringify({status:'PASS_LOCAL_PACKET',mode,manifestHash:packet.proposalManifestHash,phases:adaptiveReleasePhases.length,awsCalls:0,awsWrites:0}));return;}
  const allowMutations=mode==='apply'||mode==='resume',now=()=>Math.floor(Date.now()/1000),
    serviceDeadline=Number((packet.milestones as any)?.specification?.deadline),minimumWriteRemainingSeconds=1800,
    call=createAdaptiveReleaseAwsSession({account:packet.account,allowMutations,maximumCalls:adaptiveReleaseProductionCallLimit,
      beforeWrite:operation=>{assert(Number.isSafeInteger(serviceDeadline)&&serviceDeadline-now()>=minimumWriteRemainingSeconds,
        `release write window exhausted before ${operation}`);}});
  const identity=await call('sts:get-caller-identity',{});assert.equal(identity.Account,packet.account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  if(mode==='preflight'){
    const baseline=await readAdaptiveReleaseBaseline(call,packet.account,now),permissions=await readAdaptiveReleasePermissions(packet.account,call);
    assert.equal(permissions.hash,packet.run.manifest.permissionReadbackHash);
    const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases??adaptiveReleasePhases,external:packet.run.externalDependencies??{},...(packet.run.historicalDependencies?{historical:packet.run.historicalDependencies}:{}),
      ...(packet.run.inProgressAdoptions?{adoptions:packet.run.inProgressAdoptions}:{}),...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})});
    bindAdaptiveReleaseReadiness(readiness,groupHash,approval,now);
    console.log(JSON.stringify({status:'PASS_READ_ONLY_RELEASE_PREFLIGHT',stackHashes:Object.fromEntries(Object.entries(baseline.stacks).map(([k,v])=>[k,v.templateHash])),permissionReadbackHash:permissions.hash,readinessExpiresAt:readiness.expiresAt,awsWrites:0}));return;
  }
  const journal=new AdaptiveReleaseFileJournal(directories.journalDirectory),inputs=new AdaptiveReleaseInputStore(directories.inputDirectory),evidence=new AdaptiveReleaseEvidenceJournal(directories.evidenceDirectory),
    history=createAdaptiveReleaseMilestoneHistory({account:packet.account,journal,historical:packet.run.historicalDependencies??{},inputs,evidence}),
    milestones=createAdaptiveReleaseProductionMilestones(packet.milestones,history,call,now),pins={...hydrateAdaptiveReleaseProductionPins(packet.pins),
      resolveUpstreamProfile:async()=>milestones.resolveUpstreamProfile(),resolveLaunchBinding:async(view:LiveMaterializationView)=>milestones.resolveLaunchBinding(view.context)};
  if(mode==='recover-finalizer-evidence'){
    const phase:ReleasePhase='finalizer',plan=journal.get(phase+'/plan') as ReleaseTransactionPlan|undefined,
      complete=journal.get(phase+'/complete') as ReleaseCompletion|undefined,change=journal.get(phase+'/create-change-set-ack') as ReleaseEvidence|undefined;
    assert(plan&&complete&&change,'completed finalizer transaction required');
    for(const later of adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf(phase)+1))
      assert(!journal.get(later+'/plan')&&!journal.get(later+'/complete'),'later release phase already started: '+later);
    const baseline=await readAdaptiveReleaseBaseline(call,packet.account,now),permissions=await readAdaptiveReleasePermissions(packet.account,call);
    assert.equal(permissions.hash,packet.run.manifest.permissionReadbackHash);
    assert.equal(baseline.stacks[plan.stack].templateHash,complete.templateHash,'completed finalizer stack drift');
    const other=plan.stack==='AdaptiveRhoPlatform-dev-ExecutionPlane'?'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane';
    assert.equal(baseline.stacks[other].templateHash,complete.otherStackHash,'opposite stack drift');
    const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases??adaptiveReleasePhases,external:packet.run.externalDependencies??{},...(packet.run.historicalDependencies?{historical:packet.run.historicalDependencies}:{}),
      ...(packet.run.inProgressAdoptions?{adoptions:packet.run.inProgressAdoptions}:{}),...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})});
    bindAdaptiveReleaseReadiness(readiness,groupHash,approval,now);
    const captured:{label:string;value:unknown}[]=[],permissionGate=createAdaptiveReleasePermissionGate({account:packet.account,
      expectedHash:packet.run.manifest.permissionReadbackHash,call,now}),input=inputs.load(phase,plan.inputHash,packet.account),
      ports=createAdaptiveReleasePhasePorts(plan,input,{call,now,permissions:permissionGate,save:(label,value)=>captured.push({label,value})});
    const observed=await ports.readCompletion(plan,change);assert(observed,'finalizer readback is not complete');
    const withoutTime=(value:ReleaseCompletion)=>{const {at:_at,...rest}=value;return rest;};assert.deepEqual(withoutTime(observed),withoutTime(complete),'live finalizer completion differs from durable receipt');
    const rows=captured.filter(row=>row.label==='finalizer-readback');assert.equal(rows.length,1,'exactly one finalizer readback required');
    const recovered:any=restoreAdaptiveReleaseEvidence((rows[0].value as any).readback,packet.account);
    const receipt=evidence.appendRecoveredPhaseReadback(phase,complete,recovered,packet.account);
    console.log(JSON.stringify({status:'PASS_FINALIZER_EVIDENCE_RECOVERY',phase,digest:receipt.digest,
      qualifiedReadbackHash:complete.qualifiedReadbackHash,retainedResourceReadbackHash:complete.retainedResourceReadbackHash,
      journalWrites:0,awsWrites:0,workloadStarts:0}));return;
  }
  if(mode==='recover-launch-binding-completion'){
    const phase:ReleasePhase='launch-binding',plan=journal.get(phase+'/plan') as ReleaseTransactionPlan|undefined,
      complete=journal.get(phase+'/complete') as ReleaseCompletion|undefined,
      change=journal.get(phase+'/create-change-set-ack') as ReleaseEvidence|undefined,
      execute=journal.get(phase+'/execute-change-set-ack') as ReleaseEvidence|undefined;
    assert(plan&&change&&execute,'executed launch-binding transaction required');
    assert(!complete,'launch-binding completion already exists in durable journal');
    for(const later of adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf(phase)+1))
      assert(!journal.get(later+'/plan')&&!journal.get(later+'/complete'),'later release phase already started: '+later);
    const baseline=await readAdaptiveReleaseBaseline(call,packet.account,now),permissions=await readAdaptiveReleasePermissions(packet.account,call);
    assert.equal(permissions.hash,packet.run.manifest.permissionReadbackHash);
    assert.equal(baseline.stacks[plan.stack].templateHash,plan.templateHash,'executed launch-binding stack drift');
    const other=plan.stack==='AdaptiveRhoPlatform-dev-ExecutionPlane'?'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane';
    assert.equal(baseline.stacks[other].templateHash,plan.otherStackHash,'opposite stack drift');
    const captured:{label:string;value:unknown}[]=[],permissionGate=createAdaptiveReleasePermissionGate({account:packet.account,
      expectedHash:packet.run.manifest.permissionReadbackHash,call,now}),input=inputs.load(phase,plan.inputHash,packet.account),
      ports=createAdaptiveReleasePhasePorts(plan,input,{call,now,permissions:permissionGate,save:(label,value)=>captured.push({label,value})});
    const observed=await ports.readCompletion(plan,change);assert(observed,'launch-binding readback is not complete');
    assert.equal(observed.planHash,releaseHash(plan));
    const rows=captured.filter(row=>row.label==='launch-binding-readback');assert.equal(rows.length,1,'exactly one launch-binding readback required');
    const recovered:any=restoreAdaptiveReleaseEvidence((rows[0].value as any).readback,packet.account);
    assert.equal(releaseHash(recovered.qualified),observed.qualifiedReadbackHash);
    assert.equal(releaseHash(recovered.retained),observed.retainedResourceReadbackHash);
    const artifact={schemaVersion:'14B.adaptive-release-completion-recovery.1',phase,planHash:releaseHash(plan),
      createChangeSetAckHash:releaseHash(change),executeChangeSetAckHash:releaseHash(execute),completion:observed,readback:recovered};
    const digest=evidence.save('launch-binding-readback-recovery',redactAdaptiveReleaseEvidence(artifact,packet.account));
    console.log(JSON.stringify({status:'PASS_LAUNCH_BINDING_COMPLETION_RECOVERY',phase,digest,completion:observed,
      journalWrites:0,awsWrites:0,workloadStarts:0,workflowStarts:0}));return;
  }
  if(mode==='recover-execution-cutover-completion'){
    const phase:ReleasePhase='execution-cutover',plan=journal.get(phase+'/plan') as ReleaseTransactionPlan|undefined,
      complete=journal.get(phase+'/complete') as ReleaseCompletion|undefined,
      change=journal.get(phase+'/create-change-set-ack') as ReleaseEvidence|undefined,
      execute=journal.get(phase+'/execute-change-set-ack') as ReleaseEvidence|undefined;
    assert(plan&&change&&execute,'executed execution-cutover transaction required');
    assert(!complete,'execution-cutover completion already exists in durable journal');
    for(const later of adaptiveReleasePhases.slice(adaptiveReleasePhases.indexOf(phase)+1))
      assert(!journal.get(later+'/plan')&&!journal.get(later+'/complete'),'later release phase already started: '+later);
    const baseline=await readAdaptiveReleaseBaseline(call,packet.account,now),permissions=await readAdaptiveReleasePermissions(packet.account,call);
    assert.equal(permissions.hash,packet.run.manifest.permissionReadbackHash);
    assert.equal(baseline.stacks[plan.stack].templateHash,plan.templateHash,'executed execution-cutover stack drift');
    const other=plan.stack==='AdaptiveRhoPlatform-dev-ExecutionPlane'?'AdaptiveRhoPlatform-dev-ControlPlane':'AdaptiveRhoPlatform-dev-ExecutionPlane';
    assert.equal(baseline.stacks[other].templateHash,plan.otherStackHash,'opposite stack drift');
    const groupHash=releaseHash({group:packet.run.group,selected:packet.run.phases??adaptiveReleasePhases,external:packet.run.externalDependencies??{},...(packet.run.historicalDependencies?{historical:packet.run.historicalDependencies}:{}),
      ...(packet.run.inProgressAdoptions?{adoptions:packet.run.inProgressAdoptions}:{}),...(packet.run.auxiliaryAdoptions?{auxiliaryAdoptions:packet.run.auxiliaryAdoptions}:{})}),
      bound=bindAdaptiveReleaseReadiness(readiness,groupHash,approval,now),captured:{label:string;value:unknown}[]=[],
      permissionGate=createAdaptiveReleasePermissionGate({account:packet.account,expectedHash:packet.run.manifest.permissionReadbackHash,call,now}),
      historicalInputCompatibility={
        historicalInputHash:'sha256:3d9f70d7e38c1de5a662682d7a5f5cc0c6c74c6ca7d254cc753d637727732302',
        normalizedInputHash:'sha256:140f33aea9b9ba1ba4c3039b3b51b6dfdb29594078ff6b2c1d379280e2690460'},
      input=inputs.loadExecutionCutoverCompletionRecovery(plan.inputHash,packet.account,historicalInputCompatibility) as ExecutionCutoverReleaseInput,
      ports=createAdaptiveExecutionCutoverPorts(plan,input,{call,now,permissions:permissionGate,save:(label,value)=>captured.push({label,value}),historicalInputCompatibility,
        readiness:async(value,stage)=>({...await bound.execution(value,stage),inputHash:plan.inputHash,scheduledWatchdogInvocationsApproved:true as const})});
    const observed=await ports.readCompletion(plan,change);assert(observed,'execution-cutover readback is not complete');
    assert.equal(observed.planHash,releaseHash(plan));
    const rows=captured.filter(row=>row.label==='execution-cutover-readback');assert.equal(rows.length,1,'exactly one execution-cutover readback required');
    const recovered:any=restoreAdaptiveReleaseEvidence((rows[0].value as any).readback,packet.account);
    assert.equal(releaseHash(recovered.qualified),observed.qualifiedReadbackHash);
    assert.equal(releaseHash(recovered.retained),observed.retainedResourceReadbackHash);
    const artifact={schemaVersion:'14B.adaptive-release-completion-recovery.1',phase,planHash:releaseHash(plan),
      createChangeSetAckHash:releaseHash(change),executeChangeSetAckHash:releaseHash(execute),completion:observed,readback:recovered};
    const digest=evidence.save('execution-cutover-readback-recovery',redactAdaptiveReleaseEvidence(artifact,packet.account));
    console.log(JSON.stringify({status:'PASS_EXECUTION_CUTOVER_COMPLETION_RECOVERY',phase,digest,completion:observed,
      journalWrites:0,awsWrites:0,workloadStarts:0,workflowStarts:0}));return;
  }
  const result=await runAdaptiveReleaseProduction({account:packet.account,mode:mode==='verify'?'reconcile':'execute',...packet.run,approval,readiness,pins,...directories},
    {call,now,wait:ms=>new Promise(done=>setTimeout(done,ms)),plan:milestones.plan,launch:milestones.launch,routing:milestones.routing,
      progress:async(phase,status)=>{evidence.save('progress-'+phase+'-'+status.replace(/[^a-z0-9-]/g,'-').slice(0,50),{phase,status,at:now()});}});
  console.log(JSON.stringify({status:'PASS_ADAPTIVE_RELEASE_'+mode.toUpperCase(),manifestHash:packet.proposalManifestHash,result}));
}
main().catch(error=>{console.error(String(error?.message??error).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>').slice(0,8000));process.exitCode=1;});
