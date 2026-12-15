/** Local request/response simulator, not AWS evidence. Uses the saved full
 * topology, explicit nonconsecutive version IDs and real release composers. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {upstreamFixture} from './scientific-upstream.js';
import {releaseHash,adaptiveReleaseDependencies,type ReleaseJournal,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {adaptiveReleaseChangeSetName,type ReleaseAwsCall,type ReleaseInventory} from '../../scripts/support/adaptive-release-cfn-transport.js';
import {composeScientificUpstreamRelease,createScientificUpstreamReleasePorts,type UpstreamReleaseInput,type UpstreamReleasePhase,type UpstreamReleaseRecipe} from '../../scripts/support/scientific-upstream-release-ports.js';

export const upstreamReleasePhases:UpstreamReleasePhase[]=['validator','finalizer','companion','registered-upstream-hosts','upstream-workflows'];
export const syntheticAccount='000000000000',executionStack='AdaptiveRhoPlatform-dev-ExecutionPlane',controlStack='AdaptiveRhoPlatform-dev-ControlPlane';
const account=syntheticAccount,root=resolve(__dirname,'../../..'),folder='adaptive-baseline-20800217-3c7c-4ad1-aeb0-116186b95d64';
const read=(file:string)=>JSON.parse(readFileSync(resolve(root,'artifacts/step14b',folder,file+'.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const title=(s:string)=>s[0].toUpperCase()+s.slice(1);
function initialInventory(kind:string):ReleaseInventory{return Object.fromEntries(read(kind+'-resources').map((r:any)=>[r.LogicalResourceId,{type:r.ResourceType,physicalId:r.PhysicalResourceId}])) as ReleaseInventory;}
export function functionSnapshot(template:any,functionId:string,version:string,description?:string){
  const p=template.Resources[functionId].Properties,arn=`arn:aws:lambda:us-east-1:${account}:function:${p.FunctionName}`;
  return {Configuration:{FunctionName:p.FunctionName,FunctionArn:version==='$LATEST'?arn:arn+':'+version,Version:version,State:'Active',LastUpdateStatus:'Successful',
    Description:description??p.Description??'',Environment:structuredClone(p.Environment??{Variables:{}}),MemorySize:p.MemorySize,Timeout:p.Timeout,
    Architectures:p.Architectures,EphemeralStorage:p.EphemeralStorage,LoggingConfig:p.LoggingConfig,Role:`arn:aws:iam::${account}:role/${p.FunctionName}`,
    PackageType:p.PackageType??'Zip',...(p.PackageType==='Image'?{}:{Runtime:p.Runtime,Handler:p.Handler,CodeSha256:Buffer.from(p.Code.S3Key.match(/([a-f0-9]{64})\.zip$/)[1],'hex').toString('base64')})},
    Code:{...(p.PackageType==='Image'?{ResolvedImageUri:p.Code.ImageUri}:{}),Location:'https://example.invalid/?X-Amz-Signature=DO-NOT-SAVE'}};
}
export function workflowSnapshot(template:any,id:string,arn:string,revision='synthetic-original'){
  const p=template.Resources[id].Properties,role=p.RoleArn['Fn::GetAtt'][0];
  return {stateMachineArn:arn,revisionId:revision,definition:JSON.stringify(p.Definition),type:'STANDARD',status:'ACTIVE',
    roleArn:`arn:aws:iam::${account}:role/${template.Resources[role].Properties.RoleName}`,loggingConfiguration:{level:'OFF',includeExecutionData:false},
    tracingConfiguration:{enabled:false},encryptionConfiguration:{type:'AWS_OWNED_KEY'}};
}
export function upstreamReleaseSimulator(published?:{target:{campaignId:string;configurationHash:string;scopeHash:string;validatorImageDigest:string};codes:Record<string,any>},planReference?:any){
  const seed=upstreamFixture(),other=read('ControlPlane-template'),otherInventory=initialInventory('ControlPlane');
  const state={template:structuredClone(seed.b),inventory:initialInventory('ExecutionPlane'),now:1000,fault:'',lostAck:'',creating:false,pending:false,executed:false};
  const immutable=new Map<string,any>(),observed:Record<string,any>={},objects=new Map<string,any>(),records=new Map<string,unknown>();
  const calls:{op:string;input:any}[]=[],saved:{label:string;value:any}[]=[];
  const journal:ReleaseJournal={get:k=>records.get(k),putExclusive:(k,v)=>{assert(!records.has(k));records.set(k,structuredClone(v));}};
  for(const [id,r] of Object.entries<any>(state.template.Resources)){
    if(r.Type==='AWS::Lambda::Version'&&r.Properties.FunctionName?.Ref?.startsWith('ScientificV2')){
      const arn=state.inventory[id].physicalId;immutable.set(arn,functionSnapshot(state.template,r.Properties.FunctionName.Ref,arn.split(':').at(-1)!,r.Properties.Description));
    }
    if(r.Type==='AWS::StepFunctions::StateMachineVersion'){
      const arn=state.inventory[id].physicalId;immutable.set(arn,workflowSnapshot(state.template,r.Properties.StateMachineArn.Ref,arn));
    }
  }
  const target={account,...(published?.target??{campaignId:'v2-adaptive-acceptance-20260917',configurationHash:seed.profile.configurationHash,
    scopeHash:releaseHash('LOCAL_NEW_SCOPE'),validatorImageDigest:releaseHash('LOCAL_PUBLISHED_VALIDATOR')})};
  let current:any;
  function inputFor(phase:UpstreamReleasePhase):UpstreamReleaseInput {
    const v=observed.validator,f=observed.finalizer,h=observed['registered-upstream-hosts'];let recipe:UpstreamReleaseRecipe;
    if(phase==='validator')recipe={phase,target};
    else if(phase==='finalizer')recipe={phase,target,validator:v.functions.Validator,validatorVersionId:v.versionIds.Validator};
    else if(phase==='companion')recipe={phase,target,finalizer:f.functions.Finalizer,finalizerVersionId:f.versionIds.Finalizer};
    else if(phase==='registered-upstream-hosts'){
      const profile={...seed.profile,campaignId:target.campaignId,scopeHash:target.scopeHash,
        validator:{functionArn:v.functions.Validator.function.Configuration.FunctionArn,codeHash:target.validatorImageDigest},
        completion:{finalizerArn:f.functions.Finalizer.function.Configuration.FunctionArn,companionVersionArn:observed.companion.workflows.ScientificV2FinalizerCompanion.stateMachineArn},
        plan:planReference??{...seed.profile.plan,key:seed.profile.plan.key.replace(seed.profile.campaignId,target.campaignId),version:'LOCAL_ONLY_PUBLISHED_PLAN_VERSION'}};
      const codes=published?.codes??Object.fromEntries(['controller','observer','dispatcher'].map(k=>{const pin=releaseHash('LOCAL_ZIP_'+k).slice(7);return [k,{
        bucket:`cdk-hnb659fds-assets-${account}-us-east-1`,key:`scientific-v2/${k==='dispatcher'?'launching-dispatcher':k}/${pin}.zip`,
        versionId:'LOCAL_ONLY_'+k,sha256Base64:Buffer.from(pin,'hex').toString('base64')}];})) as any;
      recipe={phase,profile,codes:codes as any,validator:v.functions.Validator,validatorVersionId:v.versionIds.Validator,finalizer:f.functions.Finalizer,
        finalizerVersionId:f.versionIds.Finalizer,companion:observed.companion.workflows.ScientificV2FinalizerCompanion};
    }else recipe={phase,observations:Object.fromEntries(['controller','observer','dispatcher'].map(k=>[k,h.functions[title(k)]])) as any,
      versionIds:Object.fromEntries(['controller','observer','dispatcher'].map(k=>[k,h.versionIds[title(k)]]))};
    const affected=phase==='validator'?['ScientificV2ValidatorFunction']:phase==='finalizer'?['ScientificV2FinalizerFunction']:
      phase==='companion'?['ScientificV2FinalizerCompanion']:phase==='registered-upstream-hosts'?['ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction']:
        ['ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'];
    const retained:Record<string,any>={};
    for(const [id,r] of Object.entries<any>(state.template.Resources))if(
      r.Type==='AWS::Lambda::Version'&&affected.includes(r.Properties.FunctionName?.Ref)||r.Type==='AWS::StepFunctions::StateMachineVersion'&&affected.includes(r.Properties.StateMachineArn?.Ref)){
      const actual=immutable.get(state.inventory[id].physicalId);assert(actual,id);retained[id]=structuredClone(actual);}
    return {account,before:structuredClone(state.template),other,beforeInventory:structuredClone(state.inventory),otherInventory,recipe,retained};
  }
  const responseChanges=()=>{
    const {plan,c,name,changeId,stackId}=current;
    return {ChangeSetId:changeId,ChangeSetName:name,StackId:stackId,StackName:executionStack,Description:'Adaptive release '+releaseHash(plan),
      CreationTime:new Date(1000*1000).toISOString(),Status:state.creating?'CREATE_IN_PROGRESS':'CREATE_COMPLETE',ExecutionStatus:state.executed?(state.pending?'EXECUTE_IN_PROGRESS':'EXECUTE_COMPLETE'):'AVAILABLE',
      Changes:[...c.effects.modified.filter((id:string)=>!c.effects.retainedReplacements.includes(id)).map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:c.projection.template.Resources[id].Type,Action:'Modify',Replacement:'False',Scope:['Properties'],
        Details:Object.keys(c.projection.template.Resources[id].Properties).filter(k=>releaseHash(c.projection.template.Resources[id].Properties[k])!==releaseHash(c.input.before.Resources[id].Properties[k]))
          .map(k=>({Target:{Attribute:'Properties',Name:k,RequiresRecreation:'Never'}}))}})),
        ...c.effects.added.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::Lambda::Version',Action:'Add'}})),
        ...c.effects.retainedReplacements.map((id:string)=>({Type:'Resource',ResourceChange:{LogicalResourceId:id,ResourceType:'AWS::StepFunctions::StateMachineVersion',Action:'Modify',
          Replacement:'Conditional',PolicyAction:'ReplaceAndRetain',Scope:['Properties'],Details:[
            {Target:{Attribute:'Properties',Name:'Description',RequiresRecreation:'Always'},Evaluation:'Static',ChangeSource:'DirectModification'},
            {Target:{Attribute:'Properties',Name:'StateMachineRevisionId',RequiresRecreation:'Always'},Evaluation:'Dynamic',ChangeSource:'ResourceAttribute'}]}}))]};
  };
  function execute(){
    state.template=structuredClone(current.c.projection.template);state.executed=true;
    for(const [kind,id] of Object.entries<string>(current.c.versionIds)){
      const version=({Validator:'19',Finalizer:'37',Controller:'49',Observer:'53',Dispatcher:'59'} as Record<string,string>)[kind],
        functionId='ScientificV2'+kind+'Function',snapshot=functionSnapshot(state.template,functionId,version,state.template.Resources[id].Properties.Description);
      const arn=snapshot.Configuration.FunctionArn;state.inventory[id]={type:'AWS::Lambda::Version',physicalId:arn};immutable.set(arn,snapshot);
    }
    for(const id of current.c.workflowIds){const version=id==='ScientificV2FinalizerCompanion'?'73':id==='ScientificV2ObserverWorkflow'?'71':'67',arn=state.inventory[id].physicalId+':'+version;
      state.inventory[id+'Version'].physicalId=arn;immutable.set(arn,workflowSnapshot(state.template,id,arn,'synthetic-updated-'+version));}
    if(state.fault==='physical-drift')state.inventory[current.c.effects.modified[0]].physicalId+='-UNEXPECTED';
  }
  const call:ReleaseAwsCall=async(op,q)=>{
    calls.push({op,input:structuredClone(q)});if(state.fault===op)throw Error('AccessDenied: missing '+op);
    if(['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op)){
      const key=op==='s3:put-object'?'publish-template':op==='cloudformation:create-change-set'?'create-change-set':'execute-change-set';assert(records.has(current.plan.phase+'/'+key+'-intent'));}
    let r:any;
    switch(op){
      case 'sts:get-caller-identity':r={Account:account,Arn:`arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/local-test`};break;
      case 'cloudformation:describe-stacks':r={Stacks:[{StackName:q.StackName,StackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${q.StackName}/synthetic`,
        RoleARN:`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,StackStatus:state.pending&&state.executed&&q.StackName===executionStack?'UPDATE_IN_PROGRESS':'UPDATE_COMPLETE',Parameters:[]}]};break;
      case 'cloudformation:get-template':r={TemplateBody:JSON.stringify(q.StackName===controlStack?other:q.ChangeSetName?current.c.projection.template:state.template)};break;
      case 'cloudformation:list-stack-resources':{const entries=Object.entries(q.StackName===controlStack?otherInventory:state.inventory),offset=q.NextToken?100:0;
        r={StackResourceSummaries:entries.slice(offset,offset+100).map(([id,v])=>({LogicalResourceId:id,PhysicalResourceId:v.physicalId,ResourceType:v.type,ResourceStatus:'CREATE_COMPLETE'})),
          ...(entries.length>offset+100?{NextToken:'second-page'}:{})};break;}
      case 'ecs:list-tasks':r={taskArns:[]};break;
      case 'stepfunctions:list-executions':r={executions:[]};break;
      case 's3:get-bucket-versioning':r={Status:'Enabled'};break;
      case 's3:get-bucket-encryption':r={ServerSideEncryptionConfiguration:{Rules:[{ApplyServerSideEncryptionByDefault:{SSEAlgorithm:'aws:kms'}}]}};break;
      case 's3:put-object':assert.equal(q.IfNoneMatch,'*');assert(!objects.has(String(q.Key)));r={VersionId:'LOCAL_ONLY_'+current.plan.phase};
        objects.set(String(q.Key),{...r,Body:Buffer.from(q.Body as Uint8Array),ChecksumSHA256:q.ChecksumSHA256,ContentLength:(q.Body as Uint8Array).length,ServerSideEncryption:'aws:kms'});break;
      case 's3:get-object':r=objects.get(String(q.Key));assert(r);if(q.VersionId)assert.equal(q.VersionId,r.VersionId);break;
      case 'cloudformation:create-change-set':assert(!current.created);current.created=true;r={Id:current.changeId,StackId:current.stackId};break;
      case 'cloudformation:describe-change-set':assert(current.created);r=responseChanges();
        if(state.fault==='extra-change'&&q.IncludePropertyValues)r.Changes.push({...r.Changes[0],ResourceChange:{...r.Changes[0].ResourceChange,LogicalResourceId:'UNAPPROVED'}});
        if(state.fault==='delete-old-workflow')r.Changes.find((x:any)=>x.ResourceChange.ResourceType==='AWS::StepFunctions::StateMachineVersion').ResourceChange.PolicyAction='ReplaceAndDelete';break;
      case 'cloudformation:execute-change-set':assert(!state.executed);execute();r={};break;
      case 'cloudformation:describe-stack-events':r={StackEvents:[]};break;
      case 'lambda:get-function-concurrency':{
        const entry=Object.values<any>(state.template.Resources).find(v=>v.Type==='AWS::Lambda::Function'&&v.Properties.FunctionName===q.FunctionName);assert(entry);
        r={ReservedConcurrentExecutions:entry.Properties.ReservedConcurrentExecutions};if(state.fault==='active-before'&&String(q.FunctionName).includes('adaptive-controller'))r.ReservedConcurrentExecutions=1;break;}
      case 'lambda:get-alias':r={FunctionVersion:state.inventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1)};break;
      case 'lambda:get-function':{
        if(String(q.FunctionName).startsWith('arn:')){r=immutable.get(String(q.FunctionName));assert(r);}
        else {const id=Object.keys(state.template.Resources).find(k=>state.template.Resources[k].Type==='AWS::Lambda::Function'&&state.template.Resources[k].Properties.FunctionName===q.FunctionName);assert(id);
          r=functionSnapshot(state.template,id,'$LATEST');}
        r=structuredClone(r);
        if(state.fault==='retained-drift'&&current.c.retainedIds.some((id:string)=>current.c.input.beforeInventory[id].physicalId===q.FunctionName))r.Configuration.Timeout++;
        if(state.fault==='wrong-new-version'&&state.executed&&r.Configuration.Version==='19')r.Configuration.FunctionArn+='9';
        if(state.fault==='latest-drift'&&state.executed&&r.Configuration.Version==='$LATEST')r.Configuration.MemorySize++;
        break;}
      case 'stepfunctions:describe-state-machine':{
        r=immutable.get(String(q.stateMachineArn));
        if(!r){const id=Object.keys(state.inventory).find(k=>state.inventory[k].physicalId===q.stateMachineArn&&state.inventory[k].type==='AWS::StepFunctions::StateMachine');assert(id);
          const version=immutable.get(state.inventory[id+'Version'].physicalId);r=workflowSnapshot(state.template,id,String(q.stateMachineArn),version?.revisionId);}
        r=structuredClone(r);
        if(state.fault==='workflow-drift'&&state.executed)r.definition='{}';break;}
      default:throw Error('unimplemented local simulator API '+op);
    }
    if(state.lostAck===op){state.lostAck='';throw Error('lost acknowledgement after accepted mutation');}
    return structuredClone(r);
  };
  function begin(phase:UpstreamReleasePhase){
    const raw=inputFor(phase),c=composeScientificUpstreamRelease(raw),plan:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase,stack:executionStack,
      approvalId:'LOCAL-UPSTREAM-TEST-NOT-AWS-AUTHORITY',inputHash:c.inputHash,templateHash:c.templateHash,baselineHash:c.baselineHash,otherStackHash:releaseHash(other),
      reviewedEffectsHash:c.reviewedEffectsHash,issuedAt:900,expiresAt:2000,dependencyReceipts:Object.fromEntries(adaptiveReleaseDependencies[phase].map(k=>{assert(records.has(k+'/complete'));return [k,releaseHash(records.get(k+'/complete'))];}))};
    const name=adaptiveReleaseChangeSetName(plan);current={c,plan,name,changeId:`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`,
      stackId:`arn:aws:cloudformation:us-east-1:${account}:stack/${executionStack}/synthetic`,created:false};state.executed=false;
    const ports=()=>createScientificUpstreamReleasePorts(plan,raw,{call,now:()=>state.now,
      permissions:async c=>({at:state.now,inputHash:c.plan.inputHash,policyReadbackHash:releaseHash('LOCAL_ONLY_PERMISSION_FIXTURE')}),
      save:(label,value)=>{saved.push({label,value});if(label===phase+'-readback')observed[phase]=JSON.parse(JSON.stringify((value as any).readback.qualified).replaceAll('<ACCOUNT_ID>',account));}});
    return {raw,c,plan,ports,views:()=>responseChanges()};
  }
  return {state,begin,journal,records,calls,saved,observed,immutable,objects};
}
