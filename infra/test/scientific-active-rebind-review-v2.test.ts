import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planActiveValidatorRenewalV2,planActiveValidatorFinalizerRenewalV2,
  planActiveScientificWorkflowRenewalV2,planActiveRegisteredHostRenewalV2,
  planActiveFinalizerAfterValidatorV2,planActiveFinalizerCompanionRenewalV2,
  planActiveRegisteredHostsAfterCompanionV2,
  planActiveRemainingScientificWorkflowsV2,
  inspectActiveScientificRebindBaselineV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {planActiveParentDispatcherRenewalV2} from '../lib/scientific-active-parent-rebind-v2.js';
import {scientificWorkflowVersionDescriptionV2} from '../lib/scientific-upstream-deployment-v2.js';
import {reviewActiveScientificRebindChangeSet,reviewActiveParentRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';
import {reviewScientificUpstreamRelease} from '../lib/scientific-upstream-release-review.js';

const root=resolve(__dirname,'../..');
const hash=(value:unknown)=>contentHash(Buffer.from(JSON.stringify(value)));
function template(stack:'ExecutionPlane'|'ControlPlane'){
  const path=resolve(root,`artifacts/step14b/adaptive-baseline-f19e9628-344f-4d1f-9132-0b450dfd5464/${stack}-template.json`);
  const value=JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
  if(stack==='ExecutionPlane'){
    for(const kind of ['Controller','Observer','Dispatcher']){
      const variables=value.Resources[`ScientificV2${kind}Function`].Properties.Environment.Variables;
      variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH=hash(JSON.parse(variables.SCIENTIFIC_UPSTREAM_PROFILE));
    }
    for(const id of ['ScientificV2FinalizerCompanion','ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'])
      value.Resources[`${id}Version`].Properties.Description=scientificWorkflowVersionDescriptionV2(
        id,value.Resources[id].Properties.Definition);
  }
  return value;
}
const detail=(name:string)=>({Target:{Attribute:'Properties',Name:name,RequiresRecreation:'Never'},
  Evaluation:'Static',ChangeSource:'DirectModification'});
const change=(id:string,type:string,action:'Add'|'Modify',names:string[]=[])=>({Type:'Resource',ResourceChange:{
  LogicalResourceId:id,ResourceType:type,Action:action,Replacement:'False',
  ...(action==='Modify'?{Scope:['Properties'],Details:names.map(detail)}:{}),
}});
const view=(stack:string,changes:any[])=>({StackName:`AdaptiveRhoPlatform-dev-${stack}`,
  StackId:'stack-id',ChangeSetId:'change-set-id',Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:changes});

test('active validator projection uses the existing strict two-view change-set reviewer',()=>{
  const before=template('ExecutionPlane');
  const old=JSON.parse(before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const projection=planActiveValidatorRenewalV2(before,hash(before),old.campaignId,
    'v2-new-technical-e2e',hash('renewed scope'),hash('renewed validator image'));
  const changes=[change('ScientificV2ValidatorFunction','AWS::Lambda::Function','Modify',['Code','Environment']),
    change('ScientificV2ValidatorRole','AWS::IAM::Role','Modify',['Policies']),
    change(projection.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  const standard=view('ExecutionPlane',changes),detailed=structuredClone(standard);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-validator',standard,detailed,projection.template).reviewPassed,true);
  for(const mutate of [(v:any)=>v.Changes[0].ResourceChange.Replacement='True',
    (v:any)=>v.Changes[0].ResourceChange.Details[0].Target.Name='Role',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add'))]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-validator',standard,bad,projection.template));
  }
  const tampered=structuredClone(projection);
  (tampered.template as any).Resources.ScientificV2ControllerFunction.Properties.ReservedConcurrentExecutions=0;
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,tampered,'active-validator',standard,detailed,tampered.template));
});

test('active validator accepts only the exact unchanged Role dependency from its renewed inline policy',()=>{
  const before=template('ExecutionPlane');
  const old=JSON.parse(before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const projection=planActiveValidatorRenewalV2(before,hash(before),old.campaignId,
    'v2-new-technical-e2e',hash('renewed scope'),hash('renewed validator image'));
  const base=[change('ScientificV2ValidatorFunction','AWS::Lambda::Function','Modify',['Environment']),
    change('ScientificV2ValidatorRole','AWS::IAM::Role','Modify',['Policies']),
    change(projection.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  const standard=view('ExecutionPlane',structuredClone(base)),detailed=view('ExecutionPlane',structuredClone(base));
  const fn=standard.Changes[0].ResourceChange;
  fn.Details.unshift({Target:{Attribute:'Properties',Name:'Role',RequiresRecreation:'Never'},
    Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:'ScientificV2ValidatorRole.Arn'});
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-validator',standard,detailed,projection.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes[0].ResourceChange.Details[0].Target.RequiresRecreation='Always',
    (v:any)=>v.Changes[0].ResourceChange.Details[0].Evaluation='Static',
    (v:any)=>v.Changes[0].ResourceChange.Details[0].ChangeSource='DirectModification',
    (v:any)=>v.Changes[0].ResourceChange.Details[0].CausingEntity='OtherRole.Arn',
    (v:any)=>v.Changes[0].ResourceChange.Details.push(structuredClone(v.Changes[0].ResourceChange.Details[0])),
  ]){const bad=structuredClone(standard);mutate(bad);assert.throws(()=>
    reviewActiveScientificRebindChangeSet(before,projection,'active-validator',bad,detailed,projection.template));}
  const changed=structuredClone(projection);
  (changed.template as any).Resources.ScientificV2ValidatorFunction.Properties.Role={'Fn::GetAtt':['OtherRole','Arn']};
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,changed,'active-validator',standard,detailed,changed.template));
});

test('active validator accepts only the complete unchanged passive workflow dependency set',()=>{
  const before=template('ExecutionPlane');
  const old=JSON.parse(before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const projection=planActiveValidatorRenewalV2(before,hash(before),old.campaignId,
    'v2-new-technical-e2e',hash('renewed scope'),hash('renewed validator image'));
  const core=[change('ScientificV2ValidatorFunction','AWS::Lambda::Function','Modify',['Code','Environment']),
    change('ScientificV2ValidatorRole','AWS::IAM::Role','Modify',['Policies']),
    change(projection.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  const passiveIds=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
  const passives=passiveIds.map(id=>{
    const item:any=change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']);
    item.ResourceChange.Details[0].Target.Path='/Properties/Definition';
    if(id==='AdaptiveControllerWorkflow'){
      const context={Properties:{StateMachineName:before.Resources[id].Properties.StateMachineName,
        RoleArn:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-controller-workflow',
        Definition:'old-signature'}};
      item.ResourceChange.BeforeContext=JSON.stringify(context);
      item.ResourceChange.AfterContext=JSON.stringify({...context,
        Properties:{...context.Properties,Definition:'new-signature'}});
    }
    return item;
  });
  const standard=view('ExecutionPlane',core),detailed=view('ExecutionPlane',[...core,...passives]);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-validator',standard,detailed,projection.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes.pop(),
    (v:any)=>v.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.AfterContext='{"Properties":{"StateMachineName":"changed"}}',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add')),
  ]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-validator',standard,bad,projection.template));
  }
  const changed=structuredClone(projection);
  (changed.template as any).Resources.AdaptiveControllerWorkflow.Properties.Definition.TimeoutSeconds++;
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,changed,'active-validator',standard,detailed,changed.template));
});

test('post-validator finalizer admits only the exact observed passive workflow set',()=>{
  const initial=template('ExecutionPlane');
  const old=JSON.parse(initial.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const scope=hash('renewed scope'),image=hash('renewed validator image');
  const first=planActiveValidatorRenewalV2(initial,hash(initial),old.campaignId,'v2-new-technical-e2e',scope,image);
  const before=first.template as any;
  const validatorArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:99';
  const second=planActiveFinalizerAfterValidatorV2(before,first.afterTemplateHash,old.campaignId,
    'v2-new-technical-e2e',scope,image,validatorArn,first.addedVersionLogicalId);
  const core=[change('ScientificV2FinalizerFunction','AWS::Lambda::Function','Modify',['Environment']),
    change('ScientificV2FinalizerRole','AWS::IAM::Role','Modify',['Policies']),
    change(second.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  const passiveIds=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
  const passives=passiveIds.map(id=>{
    const item:any=change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']);
    item.ResourceChange.Details[0].Target.Path='/Properties/Definition';
    if(id==='AdaptiveControllerWorkflow'){
      const context={Properties:{StateMachineName:before.Resources[id].Properties.StateMachineName,
        RoleArn:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-controller-workflow',
        Definition:'old-signature'}};
      item.ResourceChange.BeforeContext=JSON.stringify(context);
      item.ResourceChange.AfterContext=JSON.stringify({...context,
        Properties:{...context.Properties,Definition:'new-signature'}});
    }
    return item;
  });
  const standard=view('ExecutionPlane',core),detailed=view('ExecutionPlane',[...core,...passives]);
  assert.equal(reviewActiveScientificRebindChangeSet(before,second,'active-finalizer-after-validator',
    standard,detailed,second.template).reviewPassed,true);
  const zipSha='sha256:'+'a'.repeat(64),zipKey='scientific-v2/finalizer/'+zipSha.slice(7)+'.zip',zipVersion='exact-version';
  const codeReceipt={bucket:'cdk-hnb659fds-assets-000000000000-us-east-1',key:zipKey,versionId:zipVersion,
    sha256Base64:Buffer.from(zipSha.slice(7),'hex').toString('base64')};
  const zipProjection=planActiveFinalizerAfterValidatorV2(before,first.afterTemplateHash,old.campaignId,
    'v2-new-technical-e2e',scope,image,validatorArn,first.addedVersionLogicalId,undefined,undefined,codeReceipt);
  assert.notEqual(zipProjection.addedVersionLogicalId,second.addedVersionLogicalId);
  assert.deepEqual(zipProjection.finalizerZipReceipt,{key:zipKey,versionId:zipVersion,sha256:zipSha});
  const zipCore=[change('ScientificV2FinalizerFunction','AWS::Lambda::Function','Modify',['Code','Environment']),
    change('ScientificV2FinalizerRole','AWS::IAM::Role','Modify',['Policies']),change(zipProjection.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  const zipStandard=view('ExecutionPlane',zipCore),zipDetailed=view('ExecutionPlane',[...zipCore,...structuredClone(passives)]);
  assert.equal(reviewActiveScientificRebindChangeSet(before,zipProjection,'active-finalizer-after-validator',zipStandard,zipDetailed,zipProjection.template).reviewPassed,true);
  const wrongZip=structuredClone(zipProjection);wrongZip.finalizerZipReceipt!.key='scientific-v2/finalizer/'+'b'.repeat(64)+'.zip';
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,wrongZip,'active-finalizer-after-validator',zipStandard,zipDetailed,wrongZip.template));
  const passiveRoleStandard=structuredClone(standard),passiveRoleDetailed=structuredClone(detailed);
  const roleEffect=passiveRoleStandard.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange;
  roleEffect.Details.push({Target:{Attribute:'Properties',Name:'Role',RequiresRecreation:'Never'},Evaluation:'Dynamic',
    ChangeSource:'ResourceAttribute',CausingEntity:'ScientificV2FinalizerRole.Arn'});
  const detailedFunction=passiveRoleDetailed.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange;
  const roleArn='arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-finalizer';
  detailedFunction.BeforeContext=JSON.stringify({Properties:{Role:roleArn,Environment:before.Resources.ScientificV2FinalizerFunction.Properties.Environment}});
  detailedFunction.AfterContext=JSON.stringify({Properties:{Role:roleArn,Environment:(second.template as any).Resources.ScientificV2FinalizerFunction.Properties.Environment}});
  assert.equal(reviewActiveScientificRebindChangeSet(before,second,'active-finalizer-after-validator',
    passiveRoleStandard,passiveRoleDetailed,second.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange.Details.find((d:any)=>d.Target.Name==='Role').CausingEntity='OtherRole.Arn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange.Details.find((d:any)=>d.Target.Name==='Role').Evaluation='Static',
  ]){const bad=structuredClone(passiveRoleStandard);mutate(bad);assert.throws(()=>reviewActiveScientificRebindChangeSet(
    before,second,'active-finalizer-after-validator',bad,passiveRoleDetailed,second.template));}
  const changedRoleContext=structuredClone(passiveRoleDetailed);const changedFunction=changedRoleContext.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange;
  changedFunction.AfterContext=JSON.stringify({Properties:{Role:roleArn+'-changed',Environment:(second.template as any).Resources.ScientificV2FinalizerFunction.Properties.Environment}});
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,second,'active-finalizer-after-validator',
    passiveRoleStandard,changedRoleContext,second.template));
  for(const mutate of [
    (v:any)=>v.Changes.pop(),
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerRole').ResourceChange.Details[0].Target.Name='AssumeRolePolicyDocument',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add')),
  ]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,second,'active-finalizer-after-validator',
      standard,bad,second.template));
  }
  const changed=structuredClone(second);
  (changed.template as any).Resources.AdaptiveControllerWorkflow.Properties.Definition.TimeoutSeconds++;
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,changed,'active-finalizer-after-validator',
    standard,detailed,changed.template));
});

test('active companion admits only the observed unchanged controller and launch passive set',()=>{
  const initial=template('ExecutionPlane');
  const old=JSON.parse(initial.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const campaign='v2-new-technical-e2e',scope=hash('renewed scope'),image=hash('renewed validator image');
  const first=planActiveValidatorRenewalV2(initial,hash(initial),old.campaignId,campaign,scope,image);
  const validatorArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:99';
  const second=planActiveFinalizerAfterValidatorV2(first.template,first.afterTemplateHash,
    old.campaignId,campaign,scope,image,validatorArn,first.addedVersionLogicalId);
  const before=second.template as any;
  const finalizerArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-finalizer:99';
  const projection=planActiveFinalizerCompanionRenewalV2(before,second.afterTemplateHash,
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId);
  const version=change('ScientificV2FinalizerCompanionVersion','AWS::StepFunctions::StateMachineVersion',
    'Modify',['Description']);
  version.ResourceChange.Replacement='True';
  version.ResourceChange.Details![0].Target.RequiresRecreation='Always';
  const revision:any={Target:{Attribute:'Properties',Name:'StateMachineRevisionId',RequiresRecreation:'Always'},
    Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',
    CausingEntity:'ScientificV2FinalizerCompanion.StateMachineRevisionId'};
  const machine=change('ScientificV2FinalizerCompanion','AWS::StepFunctions::StateMachine','Modify',['Definition']);
  const roleArnDetail:any={Target:{Attribute:'Properties',Name:'RoleArn',RequiresRecreation:'Never'},
    Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:'ScientificV2FinalizerCompanionRole.Arn'};
  machine.ResourceChange.Details=[roleArnDetail,...machine.ResourceChange.Details!];
  const role=change('ScientificV2FinalizerCompanionRole','AWS::IAM::Role','Modify',['Policies']);
  const standard=view('ExecutionPlane',[{...version,ResourceChange:{...version.ResourceChange,
    Details:[revision,...version.ResourceChange.Details!]}},machine,role]);
  const controller:any=change('AdaptiveControllerWorkflow','AWS::StepFunctions::StateMachine','Modify',['Definition']);
  controller.ResourceChange.Details[0].Target.Path='/Properties/Definition';
  const context={Properties:{StateMachineName:before.Resources.AdaptiveControllerWorkflow.Properties.StateMachineName,
    RoleArn:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-controller-workflow',
    Definition:'before-signature'}};
  controller.ResourceChange.BeforeContext=JSON.stringify(context);
  controller.ResourceChange.AfterContext=JSON.stringify({...context,
    Properties:{...context.Properties,Definition:'after-signature'}});
  const launch:any=change('ScientificV2LaunchWorkflow','AWS::StepFunctions::StateMachine','Modify',['Definition']);
  launch.ResourceChange.Details[0].Target.Path='/Properties/Definition';
  const detailedMachine=structuredClone(machine) as any;
  detailedMachine.ResourceChange.Details=detailedMachine.ResourceChange.Details.filter((x:any)=>x.Target.Name!=='RoleArn');
  const companionContext={Properties:{StateMachineName:before.Resources.ScientificV2FinalizerCompanion.Properties.StateMachineName,
    RoleArn:'arn:aws:iam::000000000000:role/adaptive-rho-dev-scientific-finalizer-companion',Definition:'before-signature'}};
  detailedMachine.ResourceChange.BeforeContext=JSON.stringify(companionContext);
  detailedMachine.ResourceChange.AfterContext=JSON.stringify({...companionContext,
    Properties:{...companionContext.Properties,Definition:'after-signature'}});
  const detailed=view('ExecutionPlane',[controller,version,detailedMachine,role,launch]);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-companion',
    standard,detailed,projection.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes.pop(),
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.AfterContext='{"Properties":{"StateMachineName":"changed"}}',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2LaunchWorkflow').ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanionRole').ResourceChange.Details[0].Target.Name='AssumeRolePolicyDocument',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add')),
  ]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-companion',
      standard,bad,projection.template));
  }
  for(const mutate of [
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.Details[0].CausingEntity='OtherRole.Arn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.Details[0].Evaluation='Static',
  ]){
    const bad=structuredClone(standard);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-companion',
      bad,detailed,projection.template));
  }
  const changedRoleContext=structuredClone(detailed);
  const companionRow=changedRoleContext.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange;
  companionRow.AfterContext=JSON.stringify({...companionContext,
    Properties:{...companionContext.Properties,RoleArn:'arn:aws:iam::000000000000:role/changed',Definition:'after-signature'}});
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-companion',
    standard,changedRoleContext,projection.template));
  const changed=structuredClone(projection);
  (changed.template as any).Resources.AdaptiveControllerWorkflow.Properties.Definition.TimeoutSeconds++;
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,changed,'active-companion',
    standard,detailed,changed.template));
});

test('active companion recovers an already materialized binding by replacing only its retained version',()=>{
  const initial=template('ExecutionPlane');
  const old=JSON.parse(initial.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
  const campaign='v2-new-technical-e2e',scope=hash('renewed scope'),image=hash('renewed validator image');
  const first=planActiveValidatorRenewalV2(initial,hash(initial),old.campaignId,campaign,scope,image);
  const validatorArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:99';
  const second=planActiveFinalizerAfterValidatorV2(first.template,first.afterTemplateHash,
    old.campaignId,campaign,scope,image,validatorArn,first.addedVersionLogicalId);
  const finalizerArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-finalizer:99';
  const complete=planActiveFinalizerCompanionRenewalV2(second.template,second.afterTemplateHash,
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId);
  const materialized=structuredClone(second.template) as any;
  for(const id of ['ScientificV2FinalizerCompanion','ScientificV2FinalizerCompanionRole'])
    materialized.Resources[id]=structuredClone((complete.template as any).Resources[id]);
  const recovery=planActiveFinalizerCompanionRenewalV2(materialized,hash(materialized),
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId);
  assert.equal(recovery.versionOnlyRecovery,true);
  assert.deepEqual(recovery.modifiedWorkflowLogicalIds,[]);
  assert.deepEqual(recovery.retainedVersionReplacementLogicalIds,['ScientificV2FinalizerCompanionVersion']);
  const version=change('ScientificV2FinalizerCompanionVersion','AWS::StepFunctions::StateMachineVersion','Modify',['Description']);
  version.ResourceChange.Replacement='True';version.ResourceChange.Details![0].Target.RequiresRecreation='Always';
  const standard=view('ExecutionPlane',[version]),detailed=structuredClone(standard);
  assert.equal(reviewScientificUpstreamRelease(materialized,{phase:'active-companion',template:recovery.template,
    added:[],modified:[],removed:[],retainedVersionReplacements:[...recovery.retainedVersionReplacementLogicalIds]},
  standard,detailed,recovery.template).reviewPassed,true);
  const adopted=planActiveFinalizerCompanionRenewalV2(complete.template,complete.afterTemplateHash,
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId);
  assert.equal(adopted.alreadyComplete,true);assert.equal(adopted.afterTemplateHash,complete.afterTemplateHash);
  assert.deepEqual(adopted.template,complete.template);
  const wrongRole=structuredClone(materialized);
  wrongRole.Resources.ScientificV2FinalizerCompanionRole=structuredClone((second.template as any).Resources.ScientificV2FinalizerCompanionRole);
  assert.throws(()=>planActiveFinalizerCompanionRenewalV2(wrongRole,hash(wrongRole),
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId));
  const wrongVersion=structuredClone(complete.template) as any;
  wrongVersion.Resources.ScientificV2FinalizerCompanionVersion.Properties.Description='foreign';
  assert.throws(()=>planActiveFinalizerCompanionRenewalV2(wrongVersion,hash(wrongVersion),
    old.campaignId,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId));
  const extra=structuredClone(detailed);extra.Changes.push(change('Unrelated','AWS::IAM::Role','Add'));
  assert.throws(()=>reviewScientificUpstreamRelease(materialized,{phase:'active-companion',template:recovery.template,
    added:[],modified:[],removed:[],retainedVersionReplacements:[...recovery.retainedVersionReplacementLogicalIds]},
  standard,extra,recovery.template));
});

test('active parent reviewer allows only in-place definition and invoke-policy effects',()=>{
  const before=template('ControlPlane');
  const oldArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-dispatcher:6';
  const newArn=oldArn.replace(/:6$/,':99');
  const projection=planActiveParentDispatcherRenewalV2(before,hash(before),oldArn,newArn);
  const changes=[change('ScientificV2Workflow80641A01','AWS::StepFunctions::StateMachine','Modify',['DefinitionString']),
    change('ScientificV2RoleDefaultPolicy9858D04E','AWS::IAM::Policy','Modify',['PolicyDocument'])];
  const standard=view('ControlPlane',changes),detailed=structuredClone(standard);
  assert.equal(reviewActiveParentRebindChangeSet(before,projection,standard,detailed,projection.template).reviewPassed,true);
  const duplicatePolicyEffect=structuredClone(detailed);
  duplicatePolicyEffect.Changes[1].ResourceChange.Details.push(
    structuredClone(duplicatePolicyEffect.Changes[1].ResourceChange.Details[0]));
  assert.equal(reviewActiveParentRebindChangeSet(before,projection,standard,duplicatePolicyEffect,
    projection.template).reviewPassed,true);
  const malformedDuplicate=structuredClone(duplicatePolicyEffect);
  malformedDuplicate.Changes[1].ResourceChange.Details[1].Evaluation='Dynamic';
  assert.throws(()=>reviewActiveParentRebindChangeSet(before,projection,standard,malformedDuplicate,
    projection.template));
  for(const mutate of [(v:any)=>v.Changes[1].ResourceChange.Details[0].Target.Name='Roles',
    (v:any)=>v.Changes[0].ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add'))]){
    const bad=structuredClone(detailed);mutate(bad);
    assert.throws(()=>reviewActiveParentRebindChangeSet(before,projection,standard,bad,projection.template));
  }
  const tampered=structuredClone(projection.template);
  tampered.Resources.ScientificV2GateBCAB9F22.Properties.Timeout++;
  assert.throws(()=>reviewActiveParentRebindChangeSet(before,projection,standard,detailed,tampered));
});

test('active finalizer reviewer requires the full retained validator/finalizer version set',()=>{
  const before=template('ExecutionPlane'),old='v2-adaptive-acceptance-20260917';
  const projection=planActiveValidatorFinalizerRenewalV2(before,hash(before),old,
    'v2-new-technical-e2e',hash('renewed scope'),
    'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-validator:99',
    hash('renewed validator image'));
  const changes=[change('ScientificV2ValidatorFunction','AWS::Lambda::Function','Modify',['Code','Environment']),
    change('ScientificV2FinalizerFunction','AWS::Lambda::Function','Modify',['Environment']),
    change('ScientificV2ValidatorRole','AWS::IAM::Role','Modify',['Policies']),
    ...projection.addedVersionLogicalIds.map(id=>change(id,'AWS::Lambda::Version','Add'))];
  const standard=view('ExecutionPlane',changes),detailed=structuredClone(standard);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-finalizer',standard,detailed,projection.template).reviewPassed,true);
  const partial=structuredClone(detailed);partial.Changes.pop();
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-finalizer',standard,partial,projection.template));
});

test('active workflow reviewer requires all three retained workflow-version replacements',()=>{
  const before=template('ExecutionPlane'),account='000000000000';
  const oldArns={finalizer:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:5`,
    observer:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:4`,
    controller:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:5`};
  const newArns=Object.fromEntries(Object.entries(oldArns).map(([kind,arn])=>[kind,arn.replace(/:\d+$/,':99')])) as typeof oldArns;
  const ids={finalizer:'ScientificV2NewFinalizerVersion',observer:'ScientificV2NewObserverVersion',
    controller:'ScientificV2NewControllerVersion'};
  for(const [kind,id] of Object.entries(ids))before.Resources[id]={Type:'AWS::Lambda::Version',
    DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{FunctionName:{Ref:`ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`}}};
  const profile=inspectActiveScientificRebindBaselineV2(before,hash(before),'v2-adaptive-acceptance-20260917').profile;
  const projection=planActiveScientificWorkflowRenewalV2(before,hash(before),profile.campaignId,
    'v2-new-technical-e2e',profile.configurationHash,oldArns,newArns,ids);
  const changes:any[]=[];
  for(const id of projection.modifiedWorkflowLogicalIds){
    changes.push(change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']));
    const replacement=change(`${id}Version`,'AWS::StepFunctions::StateMachineVersion','Modify',['Description']);
    replacement.ResourceChange.Replacement='True';
    (replacement.ResourceChange as any).PolicyAction='ReplaceAndRetain';
    replacement.ResourceChange.Details![0].Target.RequiresRecreation='Always';
    changes.push(replacement);
  }
  const standard=view('ExecutionPlane',changes),detailed=structuredClone(standard);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-workflows',standard,detailed,projection.template).reviewPassed,true);
  const changed=structuredClone(detailed);
  changed.Changes.find((row:any)=>row.ResourceChange.LogicalResourceId==='ScientificV2LaunchWorkflowVersion')
    .ResourceChange.PolicyAction='ReplaceAndDelete';
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-workflows',standard,changed,projection.template));
});

test('active registered-host reviewer permits only three profile changes and retained versions',()=>{
  const before=template('ExecutionPlane'),old='v2-adaptive-acceptance-20260917';
  const profile=inspectActiveScientificRebindBaselineV2(before,hash(before),old).profile;
  const campaignId='v2-new-technical-e2e',planDigest=hash('reviewed launch plan');
  const target={...profile,campaignId,scopeHash:hash('new scope'),
    validator:{...profile.validator,functionArn:profile.validator.functionArn.replace(/:\d+$/,':99'),codeHash:hash('new validator')},
    completion:{finalizerArn:profile.completion.finalizerArn.replace(/:\d+$/,':99'),
      companionVersionArn:profile.completion.companionVersionArn.replace(/:\d+$/,':99')},
    plan:{...profile.plan,key:`scientific-v2/launch-plans/${campaignId}/${planDigest.slice(7)}.json`,
      version:'NEW_VERSION',sha256:planDigest}};
  const receipts:any={};
  for(const kind of ['observer','dispatcher']){
    const code=before.Resources[`ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`].Properties.Code;
    const digest=/\/([a-f0-9]{64})\.zip$/.exec(code.S3Key)![1];
    receipts[kind]={bucket:code.S3Bucket,key:code.S3Key,versionId:code.S3ObjectVersion,
      sha256Base64:Buffer.from(digest,'hex').toString('base64')};
  }
  const digest=hash('repaired controller ZIP').slice(7);
  receipts.controller={bucket:receipts.observer.bucket,key:`scientific-v2/controller/${digest}.zip`,
    versionId:'NEW_CONTROLLER_VERSION',sha256Base64:Buffer.from(digest,'hex').toString('base64')};
  const projection=planActiveRegisteredHostRenewalV2(before,hash(before),old,target,receipts);
  const changes=[...projection.modifiedFunctionLogicalIds.map(id=>change(id,'AWS::Lambda::Function','Modify',
    id==='ScientificV2ControllerFunction'?['Code','Environment']:['Environment'])),
    ...Object.values(projection.addedVersionLogicalIds).map(id=>change(id,'AWS::Lambda::Version','Add'))];
  const standard=view('ExecutionPlane',changes),detailed=structuredClone(standard);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-registered-hosts',standard,detailed,projection.template).reviewPassed,true);
  const passives=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'].map(id=>{
    const item:any=change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']);
    item.ResourceChange.Details[0].Target.Path='/Properties/Definition';
    if(id==='AdaptiveControllerWorkflow'){
      const context={Properties:{StateMachineName:before.Resources[id].Properties.StateMachineName,
        RoleArn:'arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-controller-workflow',
        Definition:'old-signature'}};
      item.ResourceChange.BeforeContext=JSON.stringify(context);
      item.ResourceChange.AfterContext=JSON.stringify({...context,
        Properties:{...context.Properties,Definition:'new-signature'}});
    }
    return item;
  });
  const withPassives=view('ExecutionPlane',[...changes,...passives]);
  assert.equal(reviewActiveScientificRebindChangeSet(before,projection,'active-registered-hosts',
    standard,withPassives,projection.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes.pop(),
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.AfterContext='{"Properties":{"StateMachineName":"changed"}}',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add')),
  ]){
    const bad=structuredClone(withPassives);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-registered-hosts',
      standard,bad,projection.template));
  }
  const changed=structuredClone(projection);
  (changed.template as any).Resources.AdaptiveControllerWorkflow.Properties.Definition.TimeoutSeconds++;
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,changed,'active-registered-hosts',
    standard,withPassives,changed.template));
  const extra=structuredClone(detailed);
  extra.Changes.find((row:any)=>row.ResourceChange.LogicalResourceId==='ScientificV2ObserverFunction')
    .ResourceChange.Details.push(detail('Code'));
  assert.throws(()=>reviewActiveScientificRebindChangeSet(before,projection,'active-registered-hosts',standard,extra,projection.template));
});

test('six-stage active rebind uses observed qualified dependencies and rejects changed transitions',()=>{
  const before=template('ExecutionPlane'),oldCampaign='v2-adaptive-acceptance-20260917';
  const campaign='v2-adaptive-e2e-20261009125600',account='000000000000';
  const old=inspectActiveScientificRebindBaselineV2(before,hash(before),oldCampaign).profile;
  const scope=hash('new campaign scope'),image=hash('new validator image');
  const validatorArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator:99`;
  const finalizerArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:99`;
  const companionArn=`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:99`;
  const first=planActiveValidatorRenewalV2(before,hash(before),oldCampaign,campaign,scope,image);
  const second=planActiveFinalizerAfterValidatorV2(first.template,first.afterTemplateHash,
    oldCampaign,campaign,scope,image,validatorArn,first.addedVersionLogicalId);
  const companion=planActiveFinalizerCompanionRenewalV2(second.template,second.afterTemplateHash,
    oldCampaign,campaign,old.configurationHash,finalizerArn,second.addedVersionLogicalId);
  const planHash=hash('new launch plan');
  const profile={...old,campaignId:campaign,scopeHash:scope,
    validator:{functionArn:validatorArn,codeHash:image},
    completion:{finalizerArn,companionVersionArn:companionArn},
    plan:{...old.plan,key:`scientific-v2/launch-plans/${campaign}/${planHash.slice(7)}.json`,
      version:'NEW_PLAN_VERSION',sha256:planHash}};
  const receipts:any={};
  for(const kind of ['observer','dispatcher']){
    const code=before.Resources[`ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`].Properties.Code;
    const codeHash=/\/([a-f0-9]{64})\.zip$/.exec(code.S3Key)![1];
    receipts[kind]={bucket:code.S3Bucket,key:code.S3Key,versionId:code.S3ObjectVersion,
      sha256Base64:Buffer.from(codeHash,'hex').toString('base64')};
  }
  const controllerHash=hash('new controller ZIP').slice(7);
  receipts.controller={bucket:receipts.observer.bucket,key:`scientific-v2/controller/${controllerHash}.zip`,
    versionId:'NEW_CONTROLLER_VERSION',sha256Base64:Buffer.from(controllerHash,'hex').toString('base64')};
  const sameControllerCode=before.Resources.ScientificV2ControllerFunction.Properties.Code;
  const sameControllerHash=/\/([a-f0-9]{64})\.zip$/.exec(sameControllerCode.S3Key)![1];
  const exactReuse={...receipts,controller:{bucket:sameControllerCode.S3Bucket,key:sameControllerCode.S3Key,
    versionId:sameControllerCode.S3ObjectVersion,sha256Base64:Buffer.from(sameControllerHash,'hex').toString('base64')}};
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(companion.template,companion.afterTemplateHash,
    oldCampaign,profile,exactReuse));
  const reused=planActiveRegisteredHostsAfterCompanionV2(companion.template,companion.afterTemplateHash,
    oldCampaign,profile,exactReuse,true);
  assert.deepEqual((reused.template as any).Resources.ScientificV2ControllerFunction.Properties.Code,
    sameControllerCode);
  const correctedPlanHash=hash('materialized launch plan');
  const correctedProfile={...profile,plan:{...profile.plan,key:`scientific-v2/launch-plans/${campaign}/${correctedPlanHash.slice(7)}.json`,
    version:'EXACT_S3_VERSION',sha256:correctedPlanHash}};
  const planRecovery=planActiveRegisteredHostsAfterCompanionV2(reused.template,reused.afterTemplateHash,
    campaign,correctedProfile,exactReuse,true,false,true);
  assert.equal(JSON.parse((planRecovery.template as any).Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE).plan.version,'EXACT_S3_VERSION');
  const foreignRecovery={...correctedProfile,validator:{...correctedProfile.validator,functionArn:correctedProfile.validator.functionArn.replace(/:99$/,':100')}};
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(reused.template,reused.afterTemplateHash,
    campaign,foreignRecovery,exactReuse,true,false,true));
  const changedReuse=structuredClone(exactReuse);
  changedReuse.controller.versionId='CHANGED';
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(companion.template,companion.afterTemplateHash,
    oldCampaign,profile,changedReuse,true));
  const pilotConfiguration=hash('pilot configuration');
  const pilotFinalizer=planActiveFinalizerAfterValidatorV2(first.template,first.afterTemplateHash,
    oldCampaign,campaign,scope,image,validatorArn,first.addedVersionLogicalId,pilotConfiguration);
  const pilotCompanion=planActiveFinalizerCompanionRenewalV2(pilotFinalizer.template,pilotFinalizer.afterTemplateHash,
    oldCampaign,campaign,pilotConfiguration,finalizerArn,pilotFinalizer.addedVersionLogicalId,true);
  const pilotProfile={...profile,configurationHash:pilotConfiguration};
  const pilotHosts=planActiveRegisteredHostsAfterCompanionV2(pilotCompanion.template,pilotCompanion.afterTemplateHash,
    oldCampaign,pilotProfile,exactReuse,true,true);
  assert.equal(JSON.parse((pilotHosts.template as any).Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE).configurationHash,pilotConfiguration);
  const third=planActiveRegisteredHostsAfterCompanionV2(companion.template,companion.afterTemplateHash,
    oldCampaign,profile,receipts);
  const allRenewed=structuredClone(receipts);
  for(const kind of ['observer','dispatcher']){
    const digest=hash(`new ${kind} timeout-repair ZIP`).slice(7);
    const folder=kind==='dispatcher'?'launching-dispatcher':kind;
    allRenewed[kind]={bucket:receipts[kind].bucket,key:`scientific-v2/${folder}/${digest}.zip`,
      versionId:`NEW_${kind.toUpperCase()}_VERSION`,sha256Base64:Buffer.from(digest,'hex').toString('base64')};
  }
  const allRenewedProjection=planActiveRegisteredHostsAfterCompanionV2(companion.template,
    companion.afterTemplateHash,oldCampaign,profile,allRenewed,'all');
  assert.deepEqual(allRenewedProjection.renewedCodeLogicalIds,
    ['ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction']);
  for(const kind of ['controller','observer','dispatcher'])
    assert.deepEqual((allRenewedProjection.template as any).Resources[`ScientificV2${kind[0].toUpperCase()}${kind.slice(1)}Function`].Properties.Code,
      {S3Bucket:allRenewed[kind].bucket,S3Key:allRenewed[kind].key,S3ObjectVersion:allRenewed[kind].versionId});
  const partialRenewal=structuredClone(allRenewed);partialRenewal.observer=receipts.observer;
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(companion.template,
    companion.afterTemplateHash,oldCampaign,profile,partialRenewal,'all'));
  const partialCodeScope=structuredClone(allRenewedProjection);
  partialCodeScope.renewedCodeLogicalIds=allRenewedProjection.renewedCodeLogicalIds!.slice(0,-1);
  assert.throws(()=>reviewActiveScientificRebindChangeSet(companion.template,partialCodeScope,
    'active-registered-hosts',{}, {},partialCodeScope.template));
  const oldArns={observer:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:4`,
    controller:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:5`};
  const newArns={observer:oldArns.observer.replace(/:4$/,':99'),controller:oldArns.controller.replace(/:5$/,':99')};
  const fourth=planActiveRemainingScientificWorkflowsV2(third.template,third.afterTemplateHash,
    oldCampaign,campaign,oldArns,newArns,
    {observer:third.addedVersionLogicalIds.observer,controller:third.addedVersionLogicalIds.controller});
  assert.equal(Object.keys((fourth.template as any).Resources).length,Object.keys(before.Resources).length+5);
  assert.equal((fourth.template as any).Resources.ScientificV2FinalizerCompanionVersion.Properties.Description,
    (companion.template as any).Resources.ScientificV2FinalizerCompanionVersion.Properties.Description);
  const workflowChange=(id:string)=>{
    const replacement=change(`${id}Version`,'AWS::StepFunctions::StateMachineVersion','Modify',['Description']);
    replacement.ResourceChange.Replacement='True';
    (replacement.ResourceChange as any).PolicyAction='ReplaceAndRetain';
    replacement.ResourceChange.Details![0].Target.RequiresRecreation='Always';
    return [change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']),replacement];
  };
  const companionChanges=[...workflowChange('ScientificV2FinalizerCompanion'),
    change('ScientificV2FinalizerCompanionRole','AWS::IAM::Role','Modify',['Policies'])];
  assert.equal(reviewActiveScientificRebindChangeSet(second.template,companion,'active-companion',
    view('ExecutionPlane',companionChanges),view('ExecutionPlane',structuredClone(companionChanges)),companion.template).reviewPassed,true);
  const finalizerChanges=[change('ScientificV2FinalizerFunction','AWS::Lambda::Function','Modify',['Environment']),
    change('ScientificV2FinalizerRole','AWS::IAM::Role','Modify',['Policies']),
    change(second.addedVersionLogicalId,'AWS::Lambda::Version','Add')];
  assert.equal(reviewActiveScientificRebindChangeSet(first.template,second,'active-finalizer-after-validator',
    view('ExecutionPlane',finalizerChanges),view('ExecutionPlane',structuredClone(finalizerChanges)),second.template).reviewPassed,true);
  const remainingChanges=['ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'].flatMap(workflowChange);
  assert.throws(()=>reviewActiveScientificRebindChangeSet(third.template,fourth,'active-remaining-workflows',
    view('ExecutionPlane',remainingChanges),view('ExecutionPlane',structuredClone(remainingChanges)),fourth.template));
  const remainingPassives=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion'].map(id=>{
    const item:any=change(id,'AWS::StepFunctions::StateMachine','Modify',['Definition']);
    item.ResourceChange.Details[0].Target.Path='/Properties/Definition';
    const context={Properties:{StateMachineName:(third.template as any).Resources[id].Properties.StateMachineName,
      Definition:'old-signature'}};
    item.ResourceChange.BeforeContext=JSON.stringify(context);
    item.ResourceChange.AfterContext=JSON.stringify({...context,
      Properties:{...context.Properties,Definition:'new-signature'}});
    return item;
  });
  const remainingStandard=view('ExecutionPlane',remainingChanges);
  const remainingDetailed=view('ExecutionPlane',[...structuredClone(remainingChanges),...remainingPassives]);
  assert.equal(reviewActiveScientificRebindChangeSet(third.template,fourth,'active-remaining-workflows',
    remainingStandard,remainingDetailed,fourth.template).reviewPassed,true);
  for(const mutate of [
    (v:any)=>v.Changes.pop(),
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='AdaptiveControllerWorkflow').ResourceChange.Replacement='Conditional',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.Details[0].Target.Name='RoleArn',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.Details[0].Evaluation='Dynamic',
    (v:any)=>v.Changes.find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerCompanion').ResourceChange.AfterContext='{"Properties":{"StateMachineName":"changed"}}',
    (v:any)=>v.Changes.push(change('Unrelated','AWS::IAM::Role','Add')),
  ]){
    const bad=structuredClone(remainingDetailed);mutate(bad);
    assert.throws(()=>reviewActiveScientificRebindChangeSet(third.template,fourth,'active-remaining-workflows',
      remainingStandard,bad,fourth.template));
  }
  assert.throws(()=>reviewActiveScientificRebindChangeSet(third.template,fourth,'active-remaining-workflows',
    remainingDetailed,remainingDetailed,fourth.template));
  const changedPassive=structuredClone(fourth);
  (changedPassive.template as any).Resources.ScientificV2FinalizerCompanion.Properties.Definition.States.Rejected.Cause='changed';
  assert.throws(()=>reviewActiveScientificRebindChangeSet(third.template,changedPassive,'active-remaining-workflows',
    remainingStandard,remainingDetailed,changedPassive.template));
  const changed:any=structuredClone(companion.template);
  changed.Resources.ScientificV2FinalizerCompanion.Properties.Definition.States.Rejected.Cause='changed';
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(changed,hash(changed),oldCampaign,profile,receipts));
  const partial={...receipts};delete partial.observer;
  assert.throws(()=>planActiveRegisteredHostsAfterCompanionV2(companion.template,companion.afterTemplateHash,
    oldCampaign,profile,partial));
  const pilot = 'v2-pilot-adaptive-study-20261204';
  const pilotFirst = planActiveValidatorRenewalV2(before,hash(before),oldCampaign,pilot,scope,image);
  const pilotSecond = planActiveFinalizerAfterValidatorV2(pilotFirst.template,pilotFirst.afterTemplateHash,
    oldCampaign,pilot,scope,image,validatorArn,pilotFirst.addedVersionLogicalId,pilotConfiguration);
  const guardedCompanion = planActiveFinalizerCompanionRenewalV2(pilotSecond.template,pilotSecond.afterTemplateHash,
    oldCampaign,pilot,pilotConfiguration,finalizerArn,pilotSecond.addedVersionLogicalId,true);
  const timing = {
    campaign:pilot,configurationHash:pilotConfiguration,unitsPerShard:44,unitSeconds:120,
    workerSeconds:6000,workerPreparationAndPublicationSeconds:720,executionCollectionWaitSeconds:140,
    executionLaunchWorkflowSeconds:6600,executionWaitSeconds:110,executionObserverSeconds:6800,
    executionParentSeconds:7000,parentSeconds:11800,
  };
  const guardedProfile = {...profile,schemaVersion:'14B.scientific-upstream-profile.2' as const,
    pilotTiming:{version:'14B.pilot-timing.3' as const,timing},campaignId:pilot,configurationHash:pilotConfiguration,plan:{...profile.plan,key:profile.plan.key.replace(campaign,pilot)}};
  const guardedHosts = planActiveRegisteredHostsAfterCompanionV2(guardedCompanion.template,guardedCompanion.afterTemplateHash,
    oldCampaign,guardedProfile,allRenewed,'all',true);
  const pilotIds = {observer:guardedHosts.addedVersionLogicalIds.observer,controller:guardedHosts.addedVersionLogicalIds.controller};
  const pilotProjection = (binding?: Parameters<typeof planActiveRemainingScientificWorkflowsV2>[7]) =>
    planActiveRemainingScientificWorkflowsV2(guardedHosts.template,guardedHosts.afterTemplateHash,
      oldCampaign,pilot,oldArns,newArns,pilotIds,binding);
  const pilotWorkflows = pilotProjection({version:'14B.pilot-timing.3',timing});
  const pilotResources = (pilotWorkflows.template as any).Resources;
  const pilotObserver = pilotResources.ScientificV2ObserverWorkflow.Properties.Definition;
  const pilotLaunch = pilotResources.ScientificV2LaunchWorkflow.Properties.Definition;
  assert.equal(pilotObserver.TimeoutSeconds,6800);
  assert.match(pilotObserver.States.Wait.Seconds, /"execution" \? 110 : 10/);
  assert.equal(pilotLaunch.TimeoutSeconds,6600);
  assert.equal(pilotLaunch.States.Wait.Seconds,140);
  assert.equal(Object.keys(pilotResources).length,Object.keys(before.Resources).length+5);
  assert.throws(()=>pilotProjection(),/pilot timing required/);
  assert.throws(()=>pilotProjection({version:'14B.pilot-timing.2',timing}),/guarded pilot timing/);
  assert.throws(()=>pilotProjection({version:'14B.pilot-timing.3',timing:{...timing,configurationHash:hash('foreign')}}),
    /foreign pilot timing configuration/);
  assert.throws(()=>pilotProjection({version:'14B.pilot-timing.3',timing:{...timing,executionWaitSeconds:10}}),
    /observer can exhaust/);
  const foreign:any=structuredClone(third.template);
  foreign.Resources.ScientificV2FinalizerCompanionVersion.Properties.Description='changed';
  assert.throws(()=>planActiveRemainingScientificWorkflowsV2(foreign,hash(foreign),
    oldCampaign,campaign,oldArns,newArns,
    {observer:third.addedVersionLogicalIds.observer,controller:third.addedVersionLogicalIds.controller}));
});
