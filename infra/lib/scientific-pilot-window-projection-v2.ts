import assert from 'node:assert/strict';
import { contentHash } from './cloud-worker-contract.js';
import { reviewScientificPilotTimingV2, type ScientificPilotTimingInputV2 } from './scientific-pilot-timing-v2.js';
export { reviewScientificPilotTimingV2, type ScientificPilotTimingInputV2 } from './scientific-pilot-timing-v2.js';
import {
  assertActiveParentAdaptiveBindingsV2, assertActiveParentVerificationThrottleRetryV2,
} from './scientific-active-parent-rebind-v2.js';
import { scientificAdaptiveWorkflowDefinitionV2 } from './scientific-adaptive-workflow-v2.js';
import { scientificObservedWorkflowDefinitionV2 } from './scientific-observed-workflow-v2.js';
import { scientificLaunchWorkflowV2 } from './scientific-launch-workflow-v2.js';
import { scientificObserverWorkflowV2 } from './scientific-observer-workflow-v2.js';
import { scientificStagesV2, type ScientificStageV2 } from './scientific-work-contract-v2.js';

const hash = (value: unknown) => contentHash(Buffer.from(JSON.stringify(value)));
const gate = { 'Fn::GetAtt': ['ScientificV2GateBCAB9F22', 'Arn'] };
const gateMarker = 'PILOT_REVIEWED_GATE_INTRINSIC';
const parentId = 'ScientificV2Workflow80641A01';
const gateId = 'ScientificV2GateBCAB9F22';
const policyId = 'ScientificV2RoleDefaultPolicy9858D04E';
const queues = Object.fromEntries(scientificStagesV2.map(stage => [stage, 'unused-observed-' + stage])) as
  Record<ScientificStageV2, string>;

type AdaptivePins = Parameters<typeof assertActiveParentAdaptiveBindingsV2>[2];

/** Offline cutover projection. Requires downstream timing, funding and change-set
 * qualification before it can serve as a deployment target. */
export function projectScientificPilotParentV2(
  template: any, expectedTemplateHash: string, old: AdaptivePins | {dispatcher: string; timing: ScientificPilotTimingInputV2}, dispatcherArn: string,
  timing: ScientificPilotTimingInputV2,
  gateReadback?: { sha256: string; versionId: string; key?: string },
) {
  assert.equal(hash(template), expectedTemplateHash, 'ControlPlane baseline changed');
  const timingReview = reviewScientificPilotTimingV2(timing);
  const account = old.dispatcher.split(':')[4];
  assert.match(account, /^\d{12}$/);
  assert.match(dispatcherArn,
    new RegExp('^arn:aws:lambda:us-east-1:' + account + ':function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]{0,8}$'));
  assert.notEqual(dispatcherArn, old.dispatcher, 'new scoped dispatcher version required');
  const parent = template.Resources[parentId], policy = template.Resources[policyId];
  assert.equal(parent?.Type, 'AWS::StepFunctions::StateMachine');
  assert.equal(parent.Properties.StateMachineType, 'STANDARD');
  assert.equal(policy?.Type, 'AWS::IAM::Policy');
  const join = parent.Properties.DefinitionString['Fn::Join'];
  assert(Array.isArray(join) && join.length === 2 && join[0] === '' && Array.isArray(join[1]));
  const parts: unknown[] = join[1];
  const serialized = parts.map(part => {
    if (typeof part === 'string') {
      assert(!part.includes(gateMarker));
      return part;
    }
    assert.deepEqual(part, gate, 'unexpected state machine intrinsic');
    return gateMarker;
  }).join('');
  const definition = JSON.parse(serialized);
  const document = policy.Properties.PolicyDocument;
  let invoke: any;
  if ('timing' in old) {
    assert.equal(gateReadback, undefined, 'a retry adopts the existing gate bytes');
    assert.notEqual(old.timing.campaign,timing.campaign,'new pilot campaign required');
    assert.match(old.dispatcher,
      new RegExp('^arn:aws:lambda:us-east-1:' + account + ':function:adaptive-rho-dev-scientific-dispatcher:[1-9][0-9]{0,8}$'));
    assert.notEqual(old.timing.configurationHash,timing.configurationHash,'new pilot configuration required');
    assert.deepEqual({...timing,campaign:old.timing.campaign,configurationHash:old.timing.configurationHash},
      old.timing,'pilot retry timing drift');
    assert.deepEqual(definition,scientificPilotParentDefinitionV2(old.dispatcher,gateMarker,old.timing),
      'current scientific pilot workflow contains an unreviewed change');
    const matching=document.Statement.filter((entry:any)=>Array.isArray(entry.Resource)&&entry.Resource.includes(old.dispatcher));
    assert.equal(matching.length,1,'one current scientific dispatcher invoke statement required');
    invoke=matching[0];
    assert.deepEqual(invoke,{Effect:'Allow',Action:['lambda:InvokeFunction'],Resource:[old.dispatcher],
      Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}});
  }else{
    ({invoke}=assertActiveParentAdaptiveBindingsV2(definition,document,old));
    assertActiveParentVerificationThrottleRetryV2(definition);
    const expected=scientificAdaptiveWorkflowDefinitionV2(queues,gateMarker,old.dispatcher,{
      launchArn:old.launch,completionGateArn:old.completion,
      executionTimeoutSeconds:definition.States.DispatchExecution.TimeoutSeconds,
    });
    expected.States.VerifyAdaptivePair.Retry=definition.States.VerifyAdaptivePair.Retry;
    assert.deepEqual(definition,expected,'current adaptive workflow contains an unreviewed change');
  }
  const nextDefinition = scientificPilotParentDefinitionV2(dispatcherArn,gateMarker,timing);
  const chunks = JSON.stringify(nextDefinition).split(gateMarker);
  assert.equal(chunks.length, 9, 'scientific parent must verify all six stages');
  const target = structuredClone(template);
  target.Resources[parentId].Properties.DefinitionString['Fn::Join'][1] = chunks.flatMap((chunk, i) =>
    i === 0 ? [chunk] : [structuredClone(gate), chunk]);
  target.Resources[policyId].Properties.PolicyDocument.Statement[document.Statement.indexOf(invoke)].Resource = [dispatcherArn];
  const modifiedLogicalIds=[parentId,policyId];
  if(gateReadback){
    // This gate reads the same versioned campaign rows as the workers.
    assert.match(gateReadback.sha256,/^sha256:[a-f0-9]{64}$/);
    assert.match(gateReadback.versionId,/^[A-Za-z0-9._~-]{1,1024}$/);
    assert(!['null','PENDING','UNPUBLISHED'].includes(gateReadback.versionId));
    const current=target.Resources[gateId];
    assert.equal(current?.Type,'AWS::Lambda::Function');
    const p=current.Properties;
    assert.equal(p.FunctionName,'adaptive-rho-dev-scientific-v2-gate');
    assert.equal(p.Runtime,'nodejs22.x');
    assert.equal(p.Handler,'index.handler');
    assert.equal(p.MemorySize,256);
    assert.equal(p.Timeout,25);
    assert.deepEqual(Object.keys(p.Code).sort(),['S3Bucket','S3Key','S3ObjectVersion']);
    assert.deepEqual(p.Code.S3Bucket,{'Fn::Sub':'cdk-hnb659fds-assets-${AWS::AccountId}-us-east-1'});
    const basename=gateReadback.sha256.slice(7)+'.zip';
    const key=gateReadback.key??basename;
    assert(key===basename||key==='scientific-v2/gate/'+basename,'gate ZIP key and digest differ');
    assert.notEqual(p.Code.S3Key,key,'pilot gate must rebind to rebuilt bytes');
    p.Code={...p.Code,S3Key:key,S3ObjectVersion:gateReadback.versionId};
    modifiedLogicalIds.push(gateId);
  }
  return {
    template: target, templateHash: hash(target), timing: timingReview,
    modifiedLogicalIds,
    deployable: false as const, deploymentAuthorized: false as const,
  };
}


/** Check both live CloudFormation views. The gate Arn is an intrinsic input
 * of the policy and definition, so their standard effects can be Dynamic. */
export function reviewScientificPilotParentChangeSetV2(
 before:any,projection:ReturnType<typeof projectScientificPilotParentV2>,standard:any,detailed:any,proposed:any,
){
 assert.deepEqual(proposed,projection.template);
 assert.equal(hash(proposed),projection.templateHash);
 assert(standard.ChangeSetId&&standard.StackId);
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);
 const gateChanged=projection.modifiedLogicalIds.includes(gateId);
 const fields:Record<string,string>={[parentId]:'DefinitionString',[policyId]:'PolicyDocument',
  ...(gateChanged?{[gateId]:'Code'}:{})};
 assert.deepEqual([...projection.modifiedLogicalIds].sort(),Object.keys(fields).sort());
 const changedResources=Object.keys(before.Resources).filter(id=>hash(before.Resources[id])!==hash(proposed.Resources[id]));
 assert.deepEqual(Object.keys(before.Resources).sort(),Object.keys(proposed.Resources).sort());
 assert.deepEqual(changedResources.sort(),Object.keys(fields).sort());
 const old=before.Resources[policyId].Properties.PolicyDocument.Statement;
 const next=proposed.Resources[policyId].Properties.PolicyDocument.Statement;
 assert.equal(old.length,next.length);
 const changed=old.map((s:any,index:number)=>hash(s)!==hash(next[index])?index:-1).filter((i:number)=>i>=0);
 assert.equal(changed.length,1);
 const i=changed[0];
 assert.equal(old[i].Resource.length,gateChanged?3:1);assert.equal(next[i].Resource.length,1);
 const gateArn=gateId+'.Arn';
 type Effect=[string,string,string|null,string|null];
 const direct=(evaluation:string,path:string|null):Effect=>[evaluation,'DirectModification',null,path];
 const gateReference=(path:string|null):Effect=>['Dynamic','ResourceAttribute',gateArn,path];
 const expected:Record<string,Effect[]>[]=gateChanged?[
  {[gateId]:[direct('Static',null)],[policyId]:[direct('Dynamic',null),gateReference(null)],
   [parentId]:[direct('Dynamic',null),gateReference(null)]},
  {[gateId]:[direct('Static','/Properties/Code/S3Key'),direct('Static','/Properties/Code/S3ObjectVersion')],
   [policyId]:old[i].Resource.map((_:unknown,slot:number)=>direct('Static','/Properties/PolicyDocument/Statement/'+i+'/Resource/'+slot)),
   [parentId]:[direct('Dynamic','/Properties/DefinitionString'),gateReference('/Properties/DefinitionString')]},
 ]:[
  {[policyId]:[direct('Static',null)],[parentId]:[direct('Static',null)]},
  {[policyId]:[direct('Static','/Properties/PolicyDocument/Statement/'+i+'/Resource/0')],
   [parentId]:[direct('Static','/Properties/DefinitionString')]},
 ];
 for(const [viewIndex,view] of [standard,detailed].entries()){
  assert.equal(view.StackName,'AdaptiveRhoPlatform-dev-ControlPlane');
  assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
  assert(!view.NextToken&&!view.IncludeNestedStacks);
  assert.deepEqual(view.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId).sort(),Object.keys(fields).sort());
  for(const row of view.Changes){
   const x=row.ResourceChange,id=x.LogicalResourceId;
   assert.equal(row.Type,'Resource');assert.equal(x.Action,'Modify');assert.equal(x.ResourceType,proposed.Resources[id].Type);
   assert.equal(x.Replacement,'False');assert(!x.PolicyAction||x.PolicyAction==='Retain');
   assert(!x.ChangeSetId&&!x.ModuleInfo&&!x.ResourceDriftIgnoredAttributes?.length);
   assert.deepEqual(x.Scope,['Properties']);
   const policyDetail=!gateChanged&&viewIndex===1&&id===policyId;
   if(policyDetail){
    assert.equal(x.Details.length,1);
    const target=x.Details[0].Target;
    // CloudFormation can report a different array index from both resolved
    // contexts. Prove the actual ARN values and the sole context change.
    const path=/^\/Properties\/PolicyDocument\/Statement\/(0|[1-9][0-9]*)\/Resource\/0$/.exec(target.Path);
    assert(path&&Number(path[1])<old.length,'unexpected dispatcher resource path');
    assert.equal(target.AttributeChangeType,'Modify');
    assert.equal(target.BeforeValue,old[i].Resource[0]);
    assert.equal(target.AfterValue,next[i].Resource[0]);
    const beforeContext=JSON.parse(x.BeforeContext),afterContext=JSON.parse(x.AfterContext);
    const beforeStatements=beforeContext.Properties.PolicyDocument.Statement;
    const afterStatements=afterContext.Properties.PolicyDocument.Statement;
    assert.equal(beforeStatements.length,old.length);
    assert.equal(afterStatements.length,next.length);
    assert.deepEqual(beforeStatements[i],old[i]);
    assert.deepEqual(afterStatements[i],next[i]);
    beforeStatements[i]=afterStatements[i];
    assert.deepEqual(beforeContext,afterContext,'unreviewed IAM context change');
   }
   const seen:string[]=x.Details.map((detail:any)=>{
    assert.equal(detail.Target?.Attribute,'Properties');assert.equal(detail.Target?.Name,fields[id]);
    assert.equal(detail.Target?.RequiresRecreation,'Never');
    return JSON.stringify([detail.Evaluation,detail.ChangeSource,detail.CausingEntity??null,
     policyDetail?'/Properties/PolicyDocument/Statement/'+i+'/Resource/0':detail.Target.Path??null]);
   }).sort();
   const exact=expected[viewIndex][id];
   // A dispatcher-only change still contains the unchanged gate intrinsic.
   // It may be reported as a single Dynamic direct effect for the same field.
   const normalized=!gateChanged&&id===parentId&&seen.length===1
    ?seen.map(effect=>{const tuple=JSON.parse(effect);if(tuple[0]==='Dynamic')tuple[0]='Static';return JSON.stringify(tuple);})
    :seen;
   assert.deepEqual(normalized,exact.map(effect=>JSON.stringify(effect)).sort(),'unexpected pilot parent effect: '+id);
  }
 }
}


/** Translate the known gate and queue intrinsics to the exact deployed
 * identities before comparing every field of the live IAM policy. */
export function resolveScientificPilotParentPolicyV2(
 template:any,account:string,gateArn:string,inventory:Record<string,{type:string;physicalId:string}>,
){
 assert.match(account,/^\d{12}$/);
 assert.equal(gateArn,'arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-v2-gate');
 assert.deepEqual(inventory[gateId],{type:'AWS::Lambda::Function',physicalId:'adaptive-rho-dev-scientific-v2-gate'});
 const queueArns=new Map<string,string>();
 for(const stage of scientificStagesV2){
  const name='adaptive-rho-dev-scientific-v2-'+stage;
  const matches=Object.entries<any>(template.Resources).filter(([,r])=>r.Type==='AWS::SQS::Queue'&&r.Properties?.QueueName===name);
  assert.equal(matches.length,1,'unexpected scientific queue inventory');
  const id=matches[0][0];
  assert.deepEqual(inventory[id],{type:'AWS::SQS::Queue',physicalId:'https://sqs.us-east-1.amazonaws.com/'+account+'/'+name});
  queueArns.set(id,'arn:aws:sqs:us-east-1:'+account+':'+name);
 }
 const resource=(value:any)=>{
  if(typeof value==='string')return value;
  if(hash(value)===hash(gate))return gateArn;
  if(hash(value)===hash({'Fn::Join':['',[gate,':*']]}))return gateArn+':*';
  const id=value?.['Fn::GetAtt']?.[0],arn=queueArns.get(id);
  assert(arn,'unexpected parent policy resource intrinsic');
  assert.deepEqual(value,{'Fn::GetAtt':[id,'Arn']});
  return arn;
 };
 const document=structuredClone(template.Resources[policyId].Properties.PolicyDocument);
 for(const statement of document.Statement){
  statement.Resource=Array.isArray(statement.Resource)?statement.Resource.map(resource):resource(statement.Resource);
 }
 return document;
}

/** Separate opt-in long observer definition. The existing 10-second polling
 * path stays active on all short stages. Total calls/transitions are unchanged. */
export function projectScientificPilotObserverV2(
  observerArn: string, account: string, timing: ScientificPilotTimingInputV2,
) {
  const reviewed = reviewScientificPilotTimingV2(timing);
  assert.match(account, /^\d{12}$/);
  assert.equal(observerArn.split(':')[4], account, 'observer account mismatch');
  const target = scientificObserverWorkflowV2(observerArn);
  const numericWait = reviewed.executionWaitSeconds;
  return {
    ...target, TimeoutSeconds: reviewed.executionObserverSeconds,
    States: {
      ...target.States,
      Wait: {
        ...target.States.Wait,
        Seconds: '{% $states.input.request.stage = "execution" ? ' + numericWait + ' : 10 %}',
      },
    },
  };
}

/** The exact two launch calls and 48 collection attempts are retained. The
 * scientific execution-only Collect path needs a longer cadence than smoke. */
export function projectScientificPilotLaunchV2(
  controllerArn: string, account: string, timing: ScientificPilotTimingInputV2,
) {
  const reviewed = reviewScientificPilotTimingV2(timing);
  assert.match(account, /^\d{12}$/);
  assert.equal(controllerArn.split(':')[4], account, 'launch controller account mismatch');
  const target = scientificLaunchWorkflowV2(controllerArn);
  return {
    ...target, TimeoutSeconds: reviewed.executionLaunchWorkflowSeconds,
    States: {
      ...target.States,
      Wait: { ...target.States.Wait, Seconds: reviewed.executionCollectionWaitSeconds },
    },
  };
}


export function scientificPilotParentDefinitionV2(dispatcherArn: string, gateArn: string, timing: ScientificPilotTimingInputV2) {
  const review=reviewScientificPilotTimingV2(timing);
  const definition=scientificObservedWorkflowDefinitionV2(queues,gateArn,dispatcherArn);
  definition.TimeoutSeconds=review.parentSeconds;
  definition.States.DispatchExecution.TimeoutSeconds=review.executionParentSeconds;
  return definition;
}