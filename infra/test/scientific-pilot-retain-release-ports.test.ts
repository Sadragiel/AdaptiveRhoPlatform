import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {advanceReleaseTransaction,releaseHash,type ReleaseTransactionPlan} from '../lib/adaptive-release-transaction.js';
import {AdaptiveReleaseFileJournal} from '../scripts/support/adaptive-release-file-journal.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall,type ReleaseInventory} from '../scripts/support/adaptive-release-cfn-transport.js';
import {composeScientificPilotRetainReleaseV2,createScientificPilotRetainPortsV2,type PilotRetainReleaseInputV2}
 from '../scripts/support/scientific-pilot-retain-release-ports.js';

const account='000000000000',stack='AdaptiveRhoPlatform-dev-ExecutionPlane',controlStack='AdaptiveRhoPlatform-dev-ControlPlane';
const watchdogArn='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-adaptive-watchdog:45';
const moment=1800000000;
const activeDefinition={StartAt:'Done',States:{Done:{Type:'Succeed'}}};

function setup(){
 const before={Resources:{} as Record<string,any>},beforeInventory:ReleaseInventory={};
 const retained=Array.from({length:5},(_,i)=>{
  const logicalId='ScientificV2CampaignObserverVersion'+i.toString(16).padStart(16,'a');
  const arn='arn:aws:lambda:us-east-1:'+account+':function:adaptive-rho-dev-scientific-observer:'+(i+7);
  const codeSha256=Buffer.alloc(32,i+1).toString('base64');
  const version={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',
   Properties:{FunctionName:{Ref:'ScientificV2ObserverFunction'},CodeSha256:codeSha256}};
  before.Resources[logicalId]=version;
  beforeInventory[logicalId]={type:version.Type,physicalId:arn};
  return {logicalId,arn,codeSha256,expectedCodeSha256:codeSha256,policyAction:'Retain' as const,resourceHash:releaseHash(version)};
 });
 for(let i=0;i<494;i++){
  const id='Fixture'+i;
  before.Resources[id]={Type:'AWS::Lambda::Function'};
  beforeInventory[id]={type:'AWS::Lambda::Function',physicalId:'fixture-'+i};
 }
 const passiveId='ScientificV2LaunchWorkflow',passiveArn='arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-scientific-launch';
 before.Resources[passiveId]={Type:'AWS::StepFunctions::StateMachine',Properties:{Definition:activeDefinition}};
 beforeInventory[passiveId]={type:'AWS::StepFunctions::StateMachine',physicalId:passiveArn};
 const controlInventory:ReleaseInventory=Object.fromEntries(Array.from({length:97},(_,i)=>
  ['ControlFixture'+i,{type:'AWS::Lambda::Function',physicalId:'control-fixture-'+i}]));
 const control={Resources:Object.fromEntries(Object.entries(controlInventory).map(([id,r])=>[id,{Type:r.type}]))};
 const runtimeReferences=['scientific-v2','scientific-observer','scientific-launch','scientific-finalizer-companion','adaptive-controller']
  .map(name=>({arn:'arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-'+name,
   definitionHash:releaseHash(activeDefinition)}));
 const input:PilotRetainReleaseInputV2={account,before,control,beforeInventory,controlInventory,retained,
  runtimeReferences,watchdogArn,financialBoundaryHash:releaseHash('local-only reviewed cost')};
 const composed=composeScientificPilotRetainReleaseV2(input),bytes=Buffer.from(JSON.stringify(composed.target));
 const plan:ReleaseTransactionPlan<'pilot-retain'>={schemaVersion:'14B.adaptive-release-transaction.1',phase:'pilot-retain',stack,
  approvalId:'LOCAL-RETAIN-REPLAY',inputHash:composed.inputHash,templateHash:composed.projection.afterHash,
  baselineHash:releaseHash(before),otherStackHash:releaseHash(control),reviewedEffectsHash:composed.reviewedEffectsHash,
  issuedAt:moment-10,expiresAt:moment+1200,dependencyReceipts:{}};
 const name=adaptiveReleaseChangeSetName(plan),pin=releaseHash(plan);
 const stackId=(value:unknown)=>'arn:aws:cloudformation:us-east-1:'+account+':stack/'+value+'/test';
 const changeId='arn:aws:cloudformation:us-east-1:'+account+':changeSet/'+name+'/test';
 const journalDir=mkdtempSync(join(tmpdir(),'pilot-retain-transaction-'));
 const journal=()=>new AdaptiveReleaseFileJournal(journalDir);
 const writes:string[]=[],calls:string[]=[];
 const state={published:false,created:false,executed:false,loseExecuteReply:false,badRetainedCode:false,
  badDetailedPolicy:false,detailedWorkflowProperty:'Definition',budgetHeadroom:true,readOnly:false};
 const toRows=(inventory:ReleaseInventory)=>Object.entries(inventory).map(([LogicalResourceId,value])=>({
  LogicalResourceId,ResourceStatus:'UPDATE_COMPLETE',ResourceType:value.type,PhysicalResourceId:value.physicalId}));
 const afterInventory={...beforeInventory};
 for(const row of retained)delete afterInventory[row.logicalId];
 const call:ReleaseAwsCall=async(op,params)=>{
  calls.push(op);
  const mutating=['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'];
  if(mutating.includes(op)){
   assert(!state.readOnly,'resume used a mutation');
   const key=op==='s3:put-object'?'publish-template':op.split(':')[1];
   assert(journal().get('pilot-retain/'+key+'-intent'),'mutation sent without durable intent');
   writes.push(op);
  }
  switch(op){
   case 'sts:get-caller-identity': return {Account:account,Arn:'arn:aws:sts::'+account+':assumed-role/AdaptiveRhoPlatformDeploymentRole/local'};
   case 'cloudformation:describe-stacks': return {Stacks:[{StackName:params.StackName,StackId:stackId(params.StackName),
    StackStatus:'UPDATE_COMPLETE',RoleARN:'arn:aws:iam::'+account+':role/cdk-hnb659fds-cfn-exec-role-'+account+'-us-east-1'}]};
   case 'cloudformation:get-template': return {TemplateBody:params.StackName===controlStack?control:params.ChangeSetName||state.executed?composed.target:before};
   case 'cloudformation:list-stack-resources': return {StackResourceSummaries:toRows(params.StackName===controlStack?
    controlInventory:state.executed?afterInventory:beforeInventory)};
   case 'cloudformation:describe-stack-events': return {StackEvents:[{ClientRequestToken:'step14b-execute-change-set-'+pin.slice(7,39),
     LogicalResourceId:stack,ResourceType:'AWS::CloudFormation::Stack',ResourceStatus:'UPDATE_COMPLETE'}]};
   case 'ecs:list-tasks': return {taskArns:[]};
   case 'stepfunctions:list-executions': return {executions:[]};
   case 'stepfunctions:describe-state-machine': return {stateMachineArn:params.stateMachineArn,status:'ACTIVE',definition:JSON.stringify(activeDefinition)};
   case 'events:list-targets-by-rule': return {Targets:[{Arn:watchdogArn}]};
   case 'lambda:get-function': {
    const row=retained.find(one=>one.arn===params.FunctionName)!;
    assert(row);
    return {Configuration:{FunctionArn:row.arn,Version:row.arn.split(':').at(-1),
     CodeSha256:state.executed&&state.badRetainedCode?'other-bytes':row.codeSha256}};
   }
   case 's3:get-bucket-versioning': return {Status:'Enabled'};
   case 's3:get-bucket-encryption':return {ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};
   case 's3:put-object':
    assert(!state.published);
    assert.equal(params.IfNoneMatch,'*');
    state.published=true;
    return {VersionId:'fixture-version'};
   case 's3:get-object':
    assert(state.published);
    return {VersionId:'fixture-version',ChecksumSHA256:Buffer.from(plan.templateHash.slice(7),'hex').toString('base64'),
     ContentLength:bytes.length,Body:bytes,ServerSideEncryption:'aws:kms'};
   case 'cloudformation:create-change-set':
    assert(!state.created);
    state.created=true;
    return {Id:changeId,StackId:stackId(stack)};
   case 'cloudformation:describe-change-set':
    assert(state.created);
    return {ChangeSetId:changeId,ChangeSetName:name,StackId:stackId(stack),StackName:stack,
      Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Description:'Adaptive release '+pin,CreationTime:new Date(moment*1000).toISOString(),
      Changes:[...retained.map(row=>({Type:'Resource',ResourceChange:{Action:'Remove',ResourceType:'AWS::Lambda::Version',
       LogicalResourceId:row.logicalId,PhysicalResourceId:row.arn,
       PolicyAction:params.IncludePropertyValues&&state.badDetailedPolicy?'Delete':'Retain'}})),
       ...(params.IncludePropertyValues?[{Type:'Resource',ResourceChange:{Action:'Modify',ResourceType:'AWS::StepFunctions::StateMachine',
        LogicalResourceId:passiveId,PhysicalResourceId:passiveArn,Replacement:'False',Scope:['Properties'],
        Details:[{ChangeSource:'DirectModification',Evaluation:'Static',Target:{Attribute:'Properties',
         Name:state.detailedWorkflowProperty,Path:'/Properties/Definition',RequiresRecreation:'Never',
         AttributeChangeType:'Modify',BeforeValue:'(Truncated-Signature):'+'b'.repeat(64),
         AfterValue:'(Truncated-Signature):'+'c'.repeat(64)}}]}}]:[])]};
   case 'cloudformation:execute-change-set':
    assert(!state.executed);
    state.executed=true;
    if(state.loseExecuteReply)throw Error('uncertain execute response');
    return {};
   default:throw Error('Unexpected operation '+op);
  }
 };
 const ports=()=>createScientificPilotRetainPortsV2(plan,input,{call,now:()=>moment,save:()=>{},
  permissions:async context=>{
   assert(state.budgetHeadroom,'pilot budget has no headroom');
   return {at:moment,inputHash:releaseHash(context.input),policyReadbackHash:releaseHash('simulated live policy identity')};
  }});
 return {input,plan,pin,journal,ports,writes,calls,state};
}

test('Retain uses the existing durable protocol and recovers a lost execute reply with reads alone',async()=>{
 const f=setup();
 f.state.loseExecuteReply=true;
 await assert.rejects(advanceReleaseTransaction(f.plan,f.journal(),f.ports(),'execute',f.pin),/uncertain execute response/);
 assert.deepEqual(f.writes,['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set']);
 f.state.readOnly=true;
 const recovered=await advanceReleaseTransaction(f.plan,f.journal(),f.ports(),'reconcile');
 assert.equal(recovered.status,'complete');
 assert.equal(recovered.awsWrites,0);
 assert.equal(f.writes.length,3);
 assert.equal((await advanceReleaseTransaction(f.plan,f.journal(),f.ports(),'reconcile')).status,'already-complete');
});

test('Retain stops before execution for wrong policy and refuses a completion if a retained code hash changed',async()=>{
 const reject=setup();
 reject.state.badDetailedPolicy=true;
 await assert.rejects(advanceReleaseTransaction(reject.plan,reject.journal(),reject.ports(),'execute',reject.pin));
 assert.deepEqual(reject.writes,['s3:put-object','cloudformation:create-change-set']);
 const verify=setup();
 verify.state.badRetainedCode=true;
 await assert.rejects(advanceReleaseTransaction(verify.plan,verify.journal(),verify.ports(),'execute',verify.pin),/retained physical version code changed/);
 assert.equal(verify.journal().get('pilot-retain/complete'),undefined);
});

test('Retain cannot publish while independent preflight refuses budget headroom',async()=>{
 const f=setup();
 f.state.budgetHeadroom=false;
 await assert.rejects(advanceReleaseTransaction(f.plan,f.journal(),f.ports(),'execute',f.pin),/no headroom/);
 assert.deepEqual(f.writes,[]);
 assert.equal(f.journal().get('pilot-retain/publish-template-intent'),undefined);
});


test('Retain tolerates only an unchanged passive workflow definition in the detailed view',async()=>{
 const f=setup();
 f.state.detailedWorkflowProperty='RoleArn';
 await assert.rejects(advanceReleaseTransaction(f.plan,f.journal(),f.ports(),'execute',f.pin),/RoleArn/);
 assert(!f.writes.includes('cloudformation:execute-change-set'));
});
