import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {scientificCompletionPinsV2} from './scientific-completion-pins-v2.js';

/** StartExecution receives a qualified ARN, but IAM authorizes the BASE ARN.
 * Keep the numeric version restricted separately; do not allow latest/aliases.
 * https://docs.aws.amazon.com/step-functions/latest/dg/auth-version-alias.html
 */
export function scientificVersionStartStatementV2(versionArn:string) {
 const m=/^(arn:aws:states:us-east-1:([0-9]{12}):stateMachine:adaptive-rho-dev-scientific-(?:observer|launch|finalizer-companion)):([1-9][0-9]*)$/.exec(versionArn);
 assert(m,'invalid pinned scientific workflow ARN');
 return {Effect:'Allow',Action:['states:StartExecution'],Resource:m[1],Condition:{
  StringEquals:{'aws:RequestedRegion':'us-east-1'},
  'ForAnyValue:StringEquals':{'states:StateMachineQualifier':[m[3]]},
  Null:{'states:StateMachineQualifier':'false'}
 }};
}

/** Extract only the three known runtime edges. No generic IAM evaluator. */
export function scientificVersionStartEdgesV2(template:any) {
 const r=template.Resources,vars=r?.ScientificV2DispatcherFunction?.Properties?.Environment?.Variables;
 assert(r?.ScientificV2DispatcherFunction?.Type==='AWS::Lambda::Function'&&
  r.ScientificV2DispatcherFunction.Properties.FunctionName==='adaptive-rho-dev-scientific-dispatcher','dispatcher function missing');
 const dispatcher=JSON.parse(vars.SCIENTIFIC_DISPATCHER_PINS),launch=JSON.parse(vars.SCIENTIFIC_LAUNCH_PINS);
 const account=dispatcher.observer.account;assert.match(account,/^[0-9]{12}$/);
 const edges=[
  {role:'ScientificV2DispatcherRole',roleName:'adaptive-rho-dev-scientific-dispatcher',policy:'ScopedScientificObservation',kind:'observer',versionArn:dispatcher.observer.observerPlan.workflowVersionArn},
  {role:'ScientificV2DispatcherRole',roleName:'adaptive-rho-dev-scientific-dispatcher',policy:'StartBoundedScientificLaunch',kind:'launch',versionArn:launch.workflowArn},
  {role:'ScientificV2ObserverRole',roleName:'adaptive-rho-dev-scientific-observer',policy:'ScopedScientificObservation',kind:'finalizer-companion',versionArn:scientificCompletionPinsV2(account,dispatcher.observer.completion).companionVersionArn}
 ];
 for(const edge of edges){
  const s=scientificVersionStartStatementV2(edge.versionArn);
  assert.equal(s.Resource,`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${edge.kind}`,'workflow scope drift');
 }
 return edges;
}

function edgeStatement(template:any,edge:ReturnType<typeof scientificVersionStartEdgesV2>[number]) {
 const role=template.Resources[edge.role];assert(role?.Type==='AWS::IAM::Role'&&role.Properties.RoleName===edge.roleName,'runtime role drift');
 const policies=role.Properties.Policies;assert(Array.isArray(policies),'runtime policies missing');
 const matches=policies.filter((p:any)=>p.PolicyName===edge.policy);assert.equal(matches.length,1,'runtime policy missing/duplicated');
 const statements=matches[0].PolicyDocument.Statement;assert(Array.isArray(statements),'runtime statements missing');
 const indices=statements.flatMap((s:any,i:number)=>Array.isArray(s.Action)&&s.Action.includes('states:StartExecution')?[i]:[]);
 assert.equal(indices.length,1,'runtime StartExecution statement missing/duplicated');
 return {statements,index:indices[0]};
}

/** Reject the original defect before funding, using the already-read live
 * CloudFormation template. This is NOT proof against out-of-band IAM drift. */
export function assertScientificVersionStartPoliciesV2(template:any) {
 for(const edge of scientificVersionStartEdgesV2(template)){
  const {statements,index}=edgeStatement(template,edge);
  assert.deepEqual(statements[index],scientificVersionStartStatementV2(edge.versionArn),`incorrect versioned StartExecution policy: ${edge.role}/${edge.policy}`);
 }
}

/** Offline only. Exactly three statements in two existing roles; no publication,
 * SDK calls, new resources, runtime code/pins, trust or other permission changes.
 * Fresh live baseline/hash and a reviewed change set are required before deploy.
 */
export function patchScientificVersionStartPoliciesV2(baseline:any,reviewedHash:string) {
 assert.equal(contentHash(Buffer.from(JSON.stringify(baseline))),reviewedHash,'unreviewed IAM repair baseline');
 const template=structuredClone(baseline),changes=[];
 for(const edge of scientificVersionStartEdgesV2(template)){
  const {statements,index}=edgeStatement(template,edge),before=statements[index];
  assert.deepEqual(before,{Effect:'Allow',Action:['states:StartExecution'],Resource:edge.versionArn,
   Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}},'IAM repair baseline drift or already repaired');
  const after=scientificVersionStartStatementV2(edge.versionArn);statements[index]=after;
  changes.push({role:edge.role,policy:edge.policy,index,before,after});
 }
 assertScientificVersionStartPoliciesV2(template);
 return {template,changes,modified:['ScientificV2DispatcherRole','ScientificV2ObserverRole'],added:[],removed:[]};
}

/** A template byte/hash comparison remains mandatory alongside this structural
 * guard. Never execute adds, deletions, replacements or non-policy changes. */
export function reviewScientificStartRepairChangeSetV2(cs:any) {
 assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);
 const changes=cs.Changes.map((x:any)=>x.ResourceChange);
 assert.deepEqual(changes.map((x:any)=>x.LogicalResourceId).sort(),['ScientificV2DispatcherRole','ScientificV2ObserverRole']);
 for(const c of changes){
  assert.equal(c.Action,'Modify');assert.equal(c.ResourceType,'AWS::IAM::Role');assert.equal(c.Replacement,'False');
  assert.deepEqual(c.Scope,['Properties']);assert(c.Details?.length);
  for(const d of c.Details){assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target?.Name,'Policies');assert.equal(d.Target?.RequiresRecreation,'Never');}
 }
 return changes;
}

/** Separate explicit dependency approval. Keep the exact-two-role gate above
 * unchanged. Both AWS preview views, pinned template and live runtime equality
 * must be checked; this function alone does not authorize execution. */
export function reviewScientificStartRepairDependenciesV2(normal:any,detailed:any) {
 const roles=['ScientificV2DispatcherRole','ScientificV2ObserverRole'];
 const lambdas=['ScientificV2DispatcherFunction','ScientificV2ObserverFunction'];
 const workflows=['ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
 assert(normal.ChangeSetId&&normal.StackId,'missing change-set identity');
 assert.equal(normal.ChangeSetId,detailed.ChangeSetId);assert.equal(normal.StackId,detailed.StackId);
 const inspect=(cs:any,extras:string[],type:string,property:string)=>{
  assert.equal(cs.Status,'CREATE_COMPLETE');assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);
  assert.deepEqual(cs.Changes.map((x:any)=>x.ResourceChange.LogicalResourceId).sort(),[...roles,...extras].sort());
  reviewScientificStartRepairChangeSetV2({...cs,Changes:cs.Changes.filter((x:any)=>roles.includes(x.ResourceChange.LogicalResourceId))});
  const changes=cs.Changes.map((x:any)=>x.ResourceChange).filter((x:any)=>extras.includes(x.LogicalResourceId));
  for(const c of changes){
   assert.equal(c.Action,'Modify');assert.equal(c.ResourceType,type);assert.equal(c.Replacement,'False');assert.deepEqual(c.Scope,['Properties']);assert(c.Details?.length);
   for(const d of c.Details){
    assert.equal(d.Target?.Attribute,'Properties');assert.equal(d.Target?.Name,property);assert.equal(d.Target?.RequiresRecreation,'Never');
    if(property==='Role'){
     assert.equal(d.Evaluation,'Dynamic');assert.equal(d.ChangeSource,'ResourceAttribute');
     assert.equal(d.CausingEntity,c.LogicalResourceId.replace(/Function$/,'Role.Arn'));
    }else{assert.equal(d.Evaluation,'Static');assert.equal(d.ChangeSource,'DirectModification');assert.equal(d.Target.Path,'/Properties/Definition');}
   }
  }
  return changes;
 };
 return {roles,lambdaDependencies:inspect(normal,lambdas,'AWS::Lambda::Function','Role'),
  workflowDependencies:inspect(detailed,workflows,'AWS::StepFunctions::StateMachine','Definition')};
}
