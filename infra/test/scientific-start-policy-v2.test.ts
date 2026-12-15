import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificVersionStartStatementV2,assertScientificVersionStartPoliciesV2,patchScientificVersionStartPoliciesV2,reviewScientificStartRepairChangeSetV2,reviewScientificStartRepairDependenciesV2} from '../lib/scientific-start-policy-v2.js';
const account='000000000000',base=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-`;
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
function fixture():any {
 const legacy=(name:string)=>({Effect:'Allow',Action:['states:StartExecution'],Resource:base+name,Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}});
 const policy=(name:string,target:string)=>({PolicyName:name,PolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['logs:PutLogEvents'],Resource:'retained'},legacy(target)]}});
 return {Description:'preserve',Outputs:{Keep:{Value:'retained'}},Resources:{
  Unrelated:{Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',Properties:{FunctionName:'keep',CodeSha256:'keep'}},
  ScientificV2DispatcherFunction:{Type:'AWS::Lambda::Function',Properties:{FunctionName:'adaptive-rho-dev-scientific-dispatcher',Code:{unchanged:true},Environment:{Variables:{
   SCIENTIFIC_DISPATCHER_PINS:JSON.stringify({observer:{account,observerPlan:{workflowVersionArn:base+'observer:1'}}}),
   SCIENTIFIC_LAUNCH_PINS:JSON.stringify({workflowArn:base+'launch:2'})}}}},
  ScientificV2DispatcherRole:{Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-dispatcher',AssumeRolePolicyDocument:{keep:true},Policies:[policy('ScopedScientificObservation','observer:1'),policy('StartBoundedScientificLaunch','launch:2')]}},
  ScientificV2ObserverRole:{Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-observer',AssumeRolePolicyDocument:{keep:true},Policies:[policy('ScopedScientificObservation','finalizer-companion:1')]}}
 }};
}
test('versioned StartExecution uses base IAM resource and exact present qualifier',()=>{
 const s=scientificVersionStartStatementV2(base+'observer:1');
 assert.equal(s.Resource,base+'observer');assert.deepEqual(s.Action,['states:StartExecution']);
 assert.deepEqual(s.Condition, {StringEquals:{'aws:RequestedRegion':'us-east-1'},'ForAnyValue:StringEquals':{'states:StateMachineQualifier':['1']},Null:{'states:StateMachineQualifier':'false'}});
 assert.deepEqual(scientificVersionStartStatementV2(base+'launch:12').Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'],['12']);
});
test('unqualified, wildcard, alias, foreign service/region and zero version fail closed',()=>{
 for(const arn of [base+'observer',base+'observer:*',base+'observer:latest',base+'observer:0',base+'observer:01',base+'observer:1:2',base+'other:1',(base+'observer:1').replace('us-east-1','eu-central-1'),(base+'observer:1').replace(':states:',':lambda:')])assert.throws(()=>scientificVersionStartStatementV2(arn));
});
test('original deployed defect fails readiness even if the deployment hash matches',()=>{
 assert.throws(()=>assertScientificVersionStartPoliciesV2(fixture()),/incorrect versioned StartExecution policy/);
});
test('patch changes only three statements across exactly two existing roles',()=>{
 const before=fixture(),snapshot=structuredClone(before),p=patchScientificVersionStartPoliciesV2(before,hash(before));
 assert.deepEqual(before,snapshot);assert.equal(p.changes.length,3);assert.deepEqual(p.added,[]);assert.deepEqual(p.removed,[]);
 assert.deepEqual(p.modified,['ScientificV2DispatcherRole','ScientificV2ObserverRole']);
 assertScientificVersionStartPoliciesV2(p.template);
 const restored=structuredClone(p.template);
 for(const c of p.changes){const statements=restored.Resources[c.role].Properties.Policies.find((v:any)=>v.PolicyName===c.policy).PolicyDocument.Statement;assert.deepEqual(statements[c.index],c.after);statements[c.index]=c.before;}
 assert.deepEqual(restored,before,'every other field, pin, trust, policy and resource is preserved');
});
test('patch rejects an unreviewed hash, replay, extra action or changed condition',()=>{
 const before=fixture();assert.throws(()=>patchScientificVersionStartPoliciesV2(before,'unreviewed'),/unreviewed/);
 const fixed=patchScientificVersionStartPoliciesV2(before,hash(before)).template;
 assert.throws(()=>patchScientificVersionStartPoliciesV2(fixed,hash(fixed)),/already repaired/);
 for(const edit of [(s:any)=>s.Action.push('states:StopExecution'),(s:any)=>s.Condition.StringEquals['aws:RequestedRegion']='eu-central-1']){
  const t=fixture();edit(t.Resources.ScientificV2DispatcherRole.Properties.Policies[0].PolicyDocument.Statement[1]);
  assert.throws(()=>patchScientificVersionStartPoliciesV2(t,hash(t)),/baseline drift/);
 }
});
test('readiness rejects a removed, wrong, alias or wildcard qualifier and base-resource drift',()=>{
 for(const edit of [(s:any)=>delete s.Condition['ForAnyValue:StringEquals'],(s:any)=>s.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier']=['2'],(s:any)=>s.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier']=['latest'],(s:any)=>s.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier']=['*'],(s:any)=>delete s.Condition.Null,(s:any)=>s.Resource+=':1']){
  const before=fixture(),t=patchScientificVersionStartPoliciesV2(before,hash(before)).template;
  edit(t.Resources.ScientificV2DispatcherRole.Properties.Policies[0].PolicyDocument.Statement[1]);
  assert.throws(()=>assertScientificVersionStartPoliciesV2(t),/incorrect versioned/);
 }
});
test('missing/duplicate statement, foreign account pin and role drift reject repair',()=>{
 for(const edit of [(t:any)=>t.Resources.ScientificV2ObserverRole.Properties.Policies[0].PolicyDocument.Statement.pop(),(t:any)=>{const s=t.Resources.ScientificV2ObserverRole.Properties.Policies[0].PolicyDocument.Statement;s.push(structuredClone(s[1]));},(t:any)=>t.Resources.ScientificV2DispatcherRole.Properties.RoleName='other',(t:any)=>t.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_LAUNCH_PINS=JSON.stringify({workflowArn:base.replace(account,'111111111111')+'launch:2'})]){
  const t=fixture();edit(t);assert.throws(()=>patchScientificVersionStartPoliciesV2(t,hash(t)));
 }
});
test('change-set gate accepts only two in-place policy modifications',()=>{
 const good:any={Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:['ScientificV2DispatcherRole','ScientificV2ObserverRole'].map(id=>({ResourceChange:{LogicalResourceId:id,Action:'Modify',ResourceType:'AWS::IAM::Role',Replacement:'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:'Policies',RequiresRecreation:'Never'}}]}}))};
 assert.equal(reviewScientificStartRepairChangeSetV2(good).length,2);
 for(const edit of [(cs:any)=>cs.Changes.push(structuredClone(cs.Changes[0])),(cs:any)=>cs.Changes.pop(),(cs:any)=>cs.Changes[0].ResourceChange.Action='Add',(cs:any)=>cs.Changes[0].ResourceChange.Replacement='Conditional',(cs:any)=>cs.Changes[0].ResourceChange.Details[0].Target.Name='AssumeRolePolicyDocument',(cs:any)=>cs.Changes[0].ResourceChange.Scope.push('Tags'),(cs:any)=>cs.NextToken='more',(cs:any)=>cs.ExecutionStatus='EXECUTE_COMPLETE']){
  const cs=structuredClone(good);edit(cs);assert.throws(()=>reviewScientificStartRepairChangeSetV2(cs));
 }
});
function previews(){
 const change=(id:string,type:string,name:string,extra:any)=>({ResourceChange:{LogicalResourceId:id,Action:'Modify',ResourceType:type,Replacement:'False',Scope:['Properties'],Details:[{Target:{Attribute:'Properties',Name:name,RequiresRecreation:'Never',...(name==='Definition'?{Path:'/Properties/Definition'}:{})},...extra}]}});
 const roles=['ScientificV2DispatcherRole','ScientificV2ObserverRole'].map(id=>change(id,'AWS::IAM::Role','Policies',{Evaluation:'Static',ChangeSource:'DirectModification'}));
 const cs={ChangeSetId:'cs',StackId:'stack',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE'};
 return {normal:{...cs,Changes:[...structuredClone(roles),...['ScientificV2DispatcherFunction','ScientificV2ObserverFunction'].map(id=>change(id,'AWS::Lambda::Function','Role',{Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:id.replace(/Function$/,'Role.Arn')}))]},
  detailed:{...cs,Changes:[...structuredClone(roles),...['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion'].map(id=>change(id,'AWS::StepFunctions::StateMachine','Definition',{Evaluation:'Static',ChangeSource:'DirectModification'}))]}};
}
test('separate dependency gate accepts precisely the two observed views; original gate stays strict',()=>{
 const p=previews(),r=reviewScientificStartRepairDependenciesV2(p.normal,p.detailed);
 assert.equal(r.lambdaDependencies.length,2);assert.equal(r.workflowDependencies.length,2);
 assert.throws(()=>reviewScientificStartRepairChangeSetV2(p.normal));assert.throws(()=>reviewScientificStartRepairChangeSetV2(p.detailed));
});
test('dependency gate rejects other properties, code/versions, role refs, replacements and identity drift',()=>{
 for(const edit of [(p:any)=>p.normal.Changes[2].ResourceChange.Details[0].Target.Name='Code',
  (p:any)=>p.normal.Changes[2].ResourceChange.Details[0].CausingEntity='OtherRole.Arn',
  (p:any)=>p.normal.Changes[2].ResourceChange.Details[0].Evaluation='Static',
  (p:any)=>p.normal.Changes[2].ResourceChange.Replacement='True',
  (p:any)=>p.detailed.Changes[2].ResourceChange.Details[0].Target.Name='RoleArn',
  (p:any)=>p.detailed.Changes[2].ResourceChange.Details[0].Target.Path='/Properties/StateMachineType',
  (p:any)=>p.detailed.Changes[2].ResourceChange.LogicalResourceId='ScientificV2LaunchWorkflowVersion',
  (p:any)=>p.detailed.Changes.push(structuredClone(p.detailed.Changes[0])),
  (p:any)=>p.detailed.ChangeSetId='other', (p:any)=>p.normal.NextToken='more',
  (p:any)=>p.detailed.Changes[0].ResourceChange.Details[0].Target.Name='AssumeRolePolicyDocument']){
  const p=previews();edit(p);assert.throws(()=>reviewScientificStartRepairDependenciesV2(p.normal,p.detailed));
 }
});
