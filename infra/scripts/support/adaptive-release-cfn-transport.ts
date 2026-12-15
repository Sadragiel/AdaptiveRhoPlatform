/** Receipt-driven CloudFormation transport. No entry point and no implicit AWS
 * authority. The group runner supplies its separately reviewed permissions
 * inspector, immutable input evidence and a phase-specific full readback.
 * All mutation calls happen behind advanceReleaseTransaction's durable intent.
 * No retries, deletes, activation, funding, invocation or experiment API here. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,validateReleaseInProgressAdoption,type ReleaseTransactionPlan,type CfnReleasePhase,type ReleasePhase,type ReleaseTransactionPorts,type ReleaseEvidence,type ReleaseIntent} from '../../lib/adaptive-release-transaction.js';
import {watchdogDiagnosticDependencies} from '../../lib/adaptive-watchdog-dispatch-diagnostic.js';
import {inspectPublicationEncryption} from './publication-encryption.js';
import {redactAdaptiveReleaseEvidence} from './adaptive-release-file-journal.js';

export type ReleaseAwsCall = (operation:string,input:Record<string,unknown>)=>Promise<any>;
export type ReleaseInventory = Record<string,{type:string;physicalId:string}>;
export interface ReleaseCfnContext<Phase extends CfnReleasePhase=ReleasePhase> {
  account:string; plan:ReleaseTransactionPlan<Phase>; before:any; other:any; after:any;
  beforeInventory:ReleaseInventory; otherInventory:ReleaseInventory;
  /** Full checked input bytes, not a caller's "verified" flag. */
  input:unknown; effects:unknown;
}
export interface ReleaseCfnDependencies<Phase extends CfnReleasePhase=ReleasePhase> {
  call:ReleaseAwsCall; now():number;
  /** Must check live policies against the group's reviewed permission evidence.
   * This transport deliberately has NO default/allow-all implementation. */
  permissions(context:ReleaseCfnContext<Phase>):Promise<{at:number;inputHash:string;policyReadbackHash:string}>;
  inspectResources?(inventory:ReleaseInventory,call:ReleaseAwsCall):Promise<void>;
  review(standard:any,detailed:any,template:any):void;
  readback(inventory:ReleaseInventory,call:ReleaseAwsCall):Promise<{qualified:unknown;retained:unknown}>;
  /** Durable evidence writer: no credentials/raw account IDs/download URLs. */
  save(label:string,evidence:unknown):void;
}
const execution='AdaptiveRhoPlatform-dev-ExecutionPlane',control='AdaptiveRhoPlatform-dev-ControlPlane';
const h=(s:string)=>assert.match(s,/^sha256:[a-f0-9]{64}$/);
function noPages(r:any){assert(!r.NextToken&&!r.nextToken,'pagination requires explicit review; never accept a partial inventory');}
function body(r:any){const b=r.TemplateBody;return typeof b==='string'?JSON.parse(b):b;}
function inventory(r:any):ReleaseInventory {
  noPages(r);assert(Array.isArray(r.StackResourceSummaries));const out:ReleaseInventory={};
  for(const x of r.StackResourceSummaries){assert(x.LogicalResourceId&&x.PhysicalResourceId&&x.ResourceType);assert(!out[x.LogicalResourceId]);
    assert(!x.ResourceStatus?.includes('FAILED')&&!x.ResourceStatus?.includes('IN_PROGRESS'),'unstable resource inventory');
    out[x.LogicalResourceId]={type:x.ResourceType,physicalId:x.PhysicalResourceId};}
  return out;
}
function matchesTemplate(i:ReleaseInventory,t:any){assert.deepEqual(Object.keys(i).sort(),Object.keys(t.Resources).sort());
  for(const [id,r] of Object.entries<any>(t.Resources))assert.equal(i[id].type,r.Type,id);}
export function adaptiveReleaseChangeSetName(p:ReleaseTransactionPlan<CfnReleasePhase>){return 'step14b-'+p.phase+'-'+releaseHash(p).slice(7,39);}
export function adaptiveReleaseTemplateKey(p:ReleaseTransactionPlan<CfnReleasePhase>){return 'adaptive-release/'+(p.phase==='pilot-finalizer-asset-recovery'?'pilot-finalizer':p.phase)+'/'+p.templateHash.slice(7)+'.json';}

export function createAdaptiveCfnReleasePorts<Phase extends CfnReleasePhase>(raw:ReleaseCfnContext<Phase>,
 d:ReleaseCfnDependencies<Phase>):ReleaseTransactionPorts<Phase> {
  const c=structuredClone(raw),p=c.plan,pin=releaseHash(p),otherName=p.stack===execution?control:execution;
  assert([execution,control].includes(p.stack));assert.match(c.account,/^\d{12}$/);
  assert.equal(releaseHash(c.before),p.baselineHash);assert.equal(releaseHash(c.other),p.otherStackHash);assert.equal(releaseHash(c.after),p.templateHash);
  assert.equal(releaseHash(c.input),p.inputHash);assert.equal(releaseHash(c.effects),p.reviewedEffectsHash);
  matchesTemplate(c.beforeInventory,c.before);matchesTemplate(c.otherInventory,c.other);
  const retainedDetached=new Set<string>();
  if(p.phase==='pilot-retain'){
    const effects=c.effects as {added:string[];modified:string[];removed:string[]};
    assert.deepEqual(Object.keys(effects).sort(),['added','modified','removed']);
    assert.deepEqual(effects.added,[]);
    assert.deepEqual(effects.modified,[]);
    assert.equal(effects.removed.length,5);
    const baseline=structuredClone(c.before);
    for(const id of effects.removed){
      assert.match(id,/^ScientificV2Campaign(?:Validator|Finalizer|Controller|Observer|Dispatcher)Version[a-f0-9]+$/);
      const resource=baseline.Resources[id];
      assert.equal(resource?.Type,'AWS::Lambda::Version');
      assert.equal(resource.DeletionPolicy,'Retain');
      assert.equal(resource.UpdateReplacePolicy,'Retain');
      retainedDetached.add(id);
      delete baseline.Resources[id];
    }
    assert.deepEqual(c.after,baseline,'pilot Retain may only detach the reviewed Lambda versions');
    assert.equal(Object.keys(c.after.Resources).length,495);
  }
  const retainedReplacements:string[]=(c.effects as any).retainedReplacements??[];
  assert(Array.isArray(retainedReplacements)&&new Set(retainedReplacements).size===retainedReplacements.length);
  for(const id of retainedReplacements){const old=c.before.Resources[id],next=c.after.Resources[id];
    assert.equal(old?.Type,'AWS::StepFunctions::StateMachineVersion');assert.equal(next?.Type,old.Type);
    const expected=structuredClone(old),description=next.Properties?.Description;
    assert.match(description,/^AdaptiveRhoPlatform ScientificV2(?:FinalizerCompanion|ObserverWorkflow|LaunchWorkflow) sha256:[a-f0-9]{64}$/);
    expected.Properties.Description=description;assert.deepEqual(next,expected);
    assert.equal(next.DeletionPolicy,'Retain');assert.equal(next.UpdateReplacePolicy,'Retain');
    assert((c.effects as any).modified.includes(next.Properties.StateMachineArn.Ref),'version replacement without its reviewed workflow');}
  const optionalRetainedReplacements:string[]=(c.effects as any).optionalRetainedReplacements??[];
  assert(Array.isArray(optionalRetainedReplacements)&&new Set(optionalRetainedReplacements).size===optionalRetainedReplacements.length);
  for(const id of optionalRetainedReplacements){const old=c.before.Resources[id],next=c.after.Resources[id];
    assert(!retainedReplacements.includes(id));assert.deepEqual(next,old);
    assert(['AWS::ECS::TaskDefinition','AWS::StepFunctions::StateMachineVersion'].includes(next.Type));
    assert.equal(next.DeletionPolicy,'Retain');assert.equal(next.UpdateReplacePolicy,'Retain');
    assert((c.effects as any).equivalent?.[id]?.length,'retained dependency not in reviewed property scope');}
  const retainedLambdaVersionReplacements:string[]=p.phase==='launch-binding'&&
    Array.isArray((c.effects as any).added)&&(c.effects as any).added.length===0&&
    Array.isArray((c.effects as any).removed)&&(c.effects as any).removed.length===0&&
    Array.isArray((c.effects as any).modified)&&
    JSON.stringify((c.effects as any).modified)===JSON.stringify(['AdaptiveLaunchFunction','AdaptiveLaunchOperationalVersion'])?
    ['AdaptiveLaunchOperationalVersion']:[];
  for(const id of retainedLambdaVersionReplacements){
    assert(!retainedReplacements.includes(id)&&!optionalRetainedReplacements.includes(id));
    const old=c.before.Resources[id],next=c.after.Resources[id];
    assert.equal(id,'AdaptiveLaunchOperationalVersion','unreviewed retained Lambda version replacement');
    assert.equal(old?.Type,'AWS::Lambda::Version');assert.equal(next?.Type,old.Type);
    assert.equal(old.DeletionPolicy,'Retain');assert.equal(old.UpdateReplacePolicy,'Retain');
    assert.equal(next.DeletionPolicy,'Retain');assert.equal(next.UpdateReplacePolicy,'Retain');
    const expected=structuredClone(old);expected.Properties.Description=next.Properties?.Description;
    assert.deepEqual(next,expected,'retained Lambda version changed outside description');
    assert.deepEqual(next.Properties.FunctionName,{Ref:'AdaptiveLaunchFunction'});
    assert.match(old.Properties?.Description,/^Bound launch host(?: capsule sha256:[a-f0-9]{64})?; disabled until separately approved operational cutover$/);
    assert.match(next.Properties?.Description,/^Bound launch host capsule sha256:[a-f0-9]{64}; disabled until separately approved operational cutover$/);
    assert.notEqual(old.Properties.Description,next.Properties.Description,'retained Lambda version description did not change');
    assert.deepEqual((c.effects as any).modified,['AdaptiveLaunchFunction','AdaptiveLaunchOperationalVersion']);
  }
  const replacedWatchdogResources=new Set<string>();
  if(p.phase==='pilot-watchdog'||p.phase==='pilot-watchdog-binding-recovery'||p.phase==='pilot-watchdog-rebind'){
    const effects=c.effects as {added:string[];modified:string[];removed:string[];watchdogVersion:string};
    assert.deepEqual(effects.added,[]);assert.deepEqual(effects.removed,[]);
    const {rule,permission,config}=watchdogDiagnosticDependencies;
    const version=effects.watchdogVersion;
    assert.match(version,/^AdaptiveWatchdogCampaignVersion[a-f0-9]{16}$/);
    assert.deepEqual([...effects.modified].sort(),(p.phase==='pilot-watchdog'?['AdaptiveWatchdogFunction',version,rule,permission,config]:['AdaptiveWatchdogFunction',version]).sort());
    const prior=c.before.Resources[version],next=c.after.Resources[version],expected=structuredClone(prior);
    assert.equal(prior.Type,'AWS::Lambda::Version');
    assert.deepEqual(prior.Properties.FunctionName,{Ref:'AdaptiveWatchdogFunction'});
    assert.equal(prior.DeletionPolicy,'Retain');assert.equal(prior.UpdateReplacePolicy,'Retain');
    assert.match(next.Properties.Description,/^Qualified v2-pilot-[A-Za-z0-9._-]+ watchdog host [a-f0-9]{12}$/);
    expected.Properties.Description=next.Properties.Description;assert.deepEqual(next,expected);
    for(const id of [version,permission,config])replacedWatchdogResources.add(id);
  }
  const bucket=`cdk-hnb659fds-assets-${c.account}-us-east-1`,key=adaptiveReleaseTemplateKey(p),name=adaptiveReleaseChangeSetName(p);
  const bytes=Buffer.from(JSON.stringify(c.after)),checksum=Buffer.from(p.templateHash.slice(7),'hex').toString('base64');
  assert(bytes.length<=1_000_000);const owner={Bucket:bucket,ExpectedBucketOwner:c.account};
  const stackArn=new RegExp(`^arn:aws:cloudformation:us-east-1:${c.account}:stack/${p.stack}/[a-zA-Z0-9-]+$`);
  const changeArn=new RegExp(`^arn:aws:cloudformation:us-east-1:${c.account}:changeSet/${name}/[a-zA-Z0-9-]+$`);
  const fresh=(at:number)=>{assert(Number.isSafeInteger(at)&&at<=d.now()&&d.now()-at<=300,'stale permission/readback evidence');};
  const save=(label:string,value:unknown)=>d.save(p.phase+'-'+label,redactAdaptiveReleaseEvidence(value,c.account));
  let stopped=false;
  const call:ReleaseAwsCall=async(op,input)=>{assert(!stopped,'AWS session stopped after a failed call');
    try{return await d.call(op,structuredClone(input));}catch(e){stopped=true;throw e;}};
  const same=(plan:ReleaseTransactionPlan<Phase>)=>assert.deepEqual(plan,p);
  const token=(op:ReleaseIntent['operation'])=>'step14b-'+op+'-'+pin.slice(7,39);
  const checkIntent=(i:ReleaseIntent,op:ReleaseIntent['operation'])=>{assert.equal(i.planHash,pin);assert.equal(i.operation,op);h(i.previousHash);};
  const proof=(i:ReleaseIntent,id:unknown,e:unknown):ReleaseEvidence=>({intentHash:releaseHash(i),identityHash:releaseHash(id),proofHash:releaseHash(e)});
  async function stack(name:string){const r=await call('cloudformation:describe-stacks',{StackName:name});noPages(r);assert.equal(r.Stacks?.length,1);
    const s=r.Stacks[0];assert.equal(s.StackName,name);assert.match(s.StackId,new RegExp(`^arn:aws:cloudformation:us-east-1:${c.account}:stack/${name}/[a-zA-Z0-9-]+$`));
    assert.equal(s.RoleARN,`arn:aws:iam::${c.account}:role/cdk-hnb659fds-cfn-exec-role-${c.account}-us-east-1`);return s;}
  async function template(name:string,change?:string){return body(await call('cloudformation:get-template',{
    StackName:name,TemplateStage:'Original',...(change?{ChangeSetName:change}:{})}));}
  async function resources(name:string){
    const rows:any[]=[],seen=new Set<string>();let next:string|undefined;
    for(let page=0;page<20;page++){
      const r=await call('cloudformation:list-stack-resources',{StackName:name,...(next?{NextToken:next}:{})});
      assert(Array.isArray(r.StackResourceSummaries));rows.push(...r.StackResourceSummaries);assert(rows.length<=500,'resource inventory bound exceeded');
      if(!r.NextToken)return inventory({StackResourceSummaries:rows});
      assert(typeof r.NextToken==='string'&&r.NextToken.length>0&&!seen.has(r.NextToken),'repeated/invalid inventory page token');
      seen.add(r.NextToken);next=r.NextToken;
    }
    throw Error('resource inventory pagination bound exceeded');
  }
  async function idle(ours:ReleaseInventory,theirs:ReleaseInventory){
    for(const status of ['RUNNING','PENDING']){const r=await call('ecs:list-tasks',{cluster:'adaptive-rho-dev-execution',desiredStatus:status});
      noPages(r);assert.deepEqual(r.taskArns,[],'active ECS tasks');}
    const expected=[...Object.values(c.beforeInventory),...Object.values(c.otherInventory)].filter(x=>x.type==='AWS::StepFunctions::StateMachine');
    const flows=[...Object.values(ours),...Object.values(theirs)].filter(x=>x.type==='AWS::StepFunctions::StateMachine');
    assert(flows.length>=expected.length,'workflow inventory lost');
    for(const f of flows){assert.match(f.physicalId,new RegExp(`^arn:aws:states:us-east-1:${c.account}:stateMachine:adaptive-rho-dev-[a-z0-9-]+$`));
      const r=await call('stepfunctions:list-executions',{stateMachineArn:f.physicalId,statusFilter:'RUNNING'});noPages(r);assert.deepEqual(r.executions,[],'active workflow');}
  }
  async function objectFor(target:ReleaseTransactionPlan<CfnReleasePhase>,i:ReleaseIntent):Promise<ReleaseEvidence>{
    const targetPin=releaseHash(target),targetKey=adaptiveReleaseTemplateKey(target);
    assert.equal(i.operation,'publish-template');assert.equal(i.planHash,targetPin);assert.equal(i.previousHash,target.templateHash);
    assert.equal(target.templateHash,p.templateHash,'adopted publication template differs');
    const first=await call('s3:get-object',{...owner,Key:targetKey,ChecksumMode:'ENABLED'});
    assert(typeof first.VersionId==='string'&&first.VersionId.length>0&&first.VersionId!=='null','versioned object required');
    const r=await call('s3:get-object',{...owner,Key:targetKey,VersionId:first.VersionId,ChecksumMode:'ENABLED'});
    assert.equal(r.VersionId,first.VersionId);assert.equal(r.ChecksumSHA256,checksum);assert.equal(r.ContentLength,bytes.length);
    assert.equal(contentHash(Buffer.from(r.Body)),target.templateHash);assert.equal(contentHash(Buffer.from(first.Body)),target.templateHash);
    assert.equal(r.ServerSideEncryption,'aws:kms');
    const id={bucket,key:targetKey,version:r.VersionId},value={...id,checksum,bytes:bytes.length,templateHash:target.templateHash};save('object',value);
    return proof(i,id,value);
  }
  const object=(i:ReleaseIntent)=>objectFor(p,i);
  async function change(target:ReleaseTransactionPlan<CfnReleasePhase>=p){assert.equal(target.stack,p.stack);const targetPin=releaseHash(target),targetName=adaptiveReleaseChangeSetName(target),targetArn=new RegExp(`^arn:aws:cloudformation:us-east-1:${c.account}:changeSet/${targetName}/[a-zA-Z0-9-]+$`);
    const r=await call('cloudformation:describe-change-set',{StackName:target.stack,ChangeSetName:targetName,IncludePropertyValues:false});
    noPages(r);assert.equal(r.ChangeSetName,targetName);assert.equal(r.StackName,target.stack);assert.match(r.StackId,stackArn);assert.match(r.ChangeSetId,targetArn);
    assert.equal(r.Description,'Adaptive release '+targetPin);assert(r.CreationTime&&Date.parse(r.CreationTime)>=target.issuedAt*1000);return r;}
  const changeProof=(i:ReleaseIntent,r:any)=>proof(i,{changeSet:r.ChangeSetId,stack:r.StackId},{changeSet:r.ChangeSetId,stack:r.StackId,description:r.Description});
  const verifyChange=(e:ReleaseEvidence,r:any)=>assert.equal(e.identityHash,releaseHash({changeSet:r.ChangeSetId,stack:r.StackId}));
  return {
    now:d.now,
    async inspect(plan){same(plan);const identity=await call('sts:get-caller-identity',{});
      assert.equal(identity.Account,c.account);assert.match(identity.Arn,new RegExp(`^arn:aws:sts::${c.account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/[^/]+$`));
      const rights=await d.permissions(structuredClone(c));fresh(rights.at);assert.equal(rights.inputHash,p.inputHash);h(rights.policyReadbackHash);
      const s=await stack(p.stack),o=await stack(otherName);
      for(const x of [s,o])assert(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(x.StackStatus));
      const a=await template(p.stack),b=await template(otherName);assert.equal(releaseHash(a),p.baselineHash);assert.equal(releaseHash(b),p.otherStackHash);
      const ri=await resources(p.stack),oi=await resources(otherName);assert.deepEqual(ri,c.beforeInventory);assert.deepEqual(oi,c.otherInventory);await idle(ri,oi);
      if(d.inspectResources)await d.inspectResources(ri,call);
      save('preflight',{at:d.now(),identity,rights,stack:s,other:o,inventories:{ri,oi}});
      return {at:d.now(),region:'us-east-1',nonRoot:true,permissionsVerified:true,stack:p.stack,stackHash:releaseHash(a),otherStackHash:releaseHash(b),
        stackStatus:s.StackStatus,otherStackStatus:o.StackStatus,inspectedTasksIdle:true,inspectedWorkflowsIdle:true};
    },
    async publishTemplate(plan,i){same(plan);checkIntent(i,'publish-template');
      assert.notEqual(p.phase,'pilot-finalizer-asset-recovery','recovery requires the pinned existing template');
      assert.equal((await call('s3:get-bucket-versioning',owner)).Status,'Enabled');
      inspectPublicationEncryption('cdk',await call('s3:get-bucket-encryption',owner));
      const r=await call('s3:put-object',{...owner,Key:key,Body:bytes,ContentType:'application/json',IfNoneMatch:'*',ChecksumSHA256:checksum});
      assert(r.VersionId&&r.VersionId!=='null');const result=await object(i);
      assert.equal(result.identityHash,releaseHash({bucket,key,version:r.VersionId}));return result;
    },
    async reconcileTemplate(plan,i){same(plan);checkIntent(i,'publish-template');return object(i);},
    async createChangeSet(plan,pub,i){same(plan);checkIntent(i,'create-change-set');
      const pi:ReleaseIntent={operation:'publish-template',planHash:pin,previousHash:p.templateHash};
      const verified=await object(pi);assert.deepEqual(verified,pub);
      // Re-read the version to construct a version-qualified URL; it must identify
      // precisely the object in the persisted publication receipt.
      const r=await call('s3:get-object',{...owner,Key:key,ChecksumMode:'ENABLED'});
      assert.equal(pub.identityHash,releaseHash({bucket,key,version:r.VersionId}));
      const s=await stack(p.stack),url=`https://${bucket}.s3.us-east-1.amazonaws.com/${key}?versionId=${encodeURIComponent(r.VersionId)}`;
      const created=await call('cloudformation:create-change-set',{StackName:p.stack,ChangeSetName:name,ChangeSetType:'UPDATE',
        Description:'Adaptive release '+pin,ClientToken:token('create-change-set'),TemplateURL:url,RoleARN:s.RoleARN,
        Capabilities:['CAPABILITY_NAMED_IAM'],Parameters:(s.Parameters??[]).map((x:any)=>({ParameterKey:x.ParameterKey,UsePreviousValue:true}))});
      assert.match(created.Id,changeArn);assert.equal(created.StackId,s.StackId);
      const value={ChangeSetId:created.Id,StackId:created.StackId,Description:'Adaptive release '+pin};save('change-created',value);return changeProof(i,value);
    },
    async reconcileChangeSet(plan,pub,i){same(plan);checkIntent(i,'create-change-set');
      const pi:ReleaseIntent={operation:'publish-template',planHash:pin,previousHash:p.templateHash};assert.deepEqual(await object(pi),pub);
      const r=await change();save('change-reconciled',r);return changeProof(i,r);
    },
    async inspectAdoptedInProgress(plan,raw){same(plan);const adoption=validateReleaseInProgressAdoption(plan,raw),prior=adoption.priorPlan;
      const publication=await objectFor(prior,adoption.publicationIntent);assert.deepEqual(publication,adoption.publicationAck);
      const existing=await change(prior);assert.equal(existing.Status,'CREATE_COMPLETE',existing.StatusReason);assert.equal(existing.ExecutionStatus,'AVAILABLE');
      const changeSet=changeProof(adoption.createChangeSetIntent,existing);assert.deepEqual(changeSet,adoption.createChangeSetAck);
      save('adopted-in-progress',{pins:adoption.pins,status:existing.Status,executionStatus:existing.ExecutionStatus});return{publication,changeSet};
    },
    async reviewChangeSet(plan,e,adoption){same(plan);if(adoption)validateReleaseInProgressAdoption(plan,adoption);const standard=await change(adoption?.priorPlan);verifyChange(e,standard);
      if(['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(standard.Status))return null;
      assert.equal(standard.Status,'CREATE_COMPLETE',standard.StatusReason);assert.equal(standard.ExecutionStatus,'AVAILABLE');
      const detailed=await call('cloudformation:describe-change-set',{StackName:p.stack,ChangeSetName:standard.ChangeSetId,IncludePropertyValues:true});
      noPages(detailed);const proposed=await template(p.stack,standard.ChangeSetId);
      assert.deepEqual(proposed,c.after);d.review(standard,detailed,proposed);save('review',{standard,detailed,template:proposed});
      return {at:d.now(),templateHash:p.templateHash,baselineHash:p.baselineHash,otherStackHash:p.otherStackHash,reviewedEffectsHash:p.reviewedEffectsHash,
        standardHash:releaseHash(standard),detailedHash:releaseHash(detailed),changeSetIdentityHash:e.identityHash,standardAndDetailedAccepted:true,available:true};
    },
    async executeChangeSet(plan,e,i,adoption){same(plan);checkIntent(i,'execute-change-set');if(adoption)validateReleaseInProgressAdoption(plan,adoption);const r=await change(adoption?.priorPlan);verifyChange(e,r);
      assert.equal(r.Status,'CREATE_COMPLETE');assert.equal(r.ExecutionStatus,'AVAILABLE');
      await call('cloudformation:execute-change-set',{StackName:p.stack,ChangeSetName:r.ChangeSetId,ClientRequestToken:token('execute-change-set')});
    },
    async readCompletion(plan,_e){same(plan);const s=await stack(p.stack);
      const events=await call('cloudformation:describe-stack-events',{StackName:p.stack});
      // CloudFormation may remove an executed change set before this readback.
      // The transaction already bound its reviewed identity into the durable
      // execute intent. Prove completion using that execution's exact client
      // token, the live stack/template and complete resource readback instead.
      const owned=(events.StackEvents??[]).filter((event:any)=>event.ClientRequestToken===token('execute-change-set'));
      for(const event of owned)if(
        /AccessDenied|not authorized|access denied/i.test(event.ResourceStatusReason??''))throw Error('AccessDenied: '+event.ResourceStatusReason);
      assert(!/FAILED|ROLLBACK|DELETE/.test(s.StackStatus),'deployment failed: '+s.StackStatus);
      if(s.StackStatus!=='UPDATE_COMPLETE')return null;
      // Stack events are a bounded recent window and may already have rotated.
      // When this execution is still present, it must contain its exact terminal
      // stack event; otherwise the immutable review/execute journal plus the
      // full live template/resource readback below remain the authority.
      if(owned.length)assert(owned.some((event:any)=>event.LogicalResourceId===p.stack&&event.ResourceType==='AWS::CloudFormation::Stack'&&event.ResourceStatus==='UPDATE_COMPLETE'),
        'observed approved execution token lacks its terminal stack event');
      assert.equal(releaseHash(await template(p.stack)),p.templateHash);
      const o=await stack(otherName);assert(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(o.StackStatus));
      assert.equal(releaseHash(await template(otherName)),p.otherStackHash);
      const ri=await resources(p.stack),oi=await resources(otherName);matchesTemplate(ri,c.after);assert.deepEqual(oi,c.otherInventory);
      const modified=new Set<string>((c.effects as any).modified??[]);
      for(const [id,value] of Object.entries(c.beforeInventory)){
        if(retainedDetached.has(id)){assert.equal(ri[id],undefined);continue;}
        const taskReplacement=modified.has(id)&&value.type==='AWS::ECS::TaskDefinition';
        if(taskReplacement){assert.equal(c.after.Resources[id].DeletionPolicy,'Retain');assert.equal(c.after.Resources[id].UpdateReplacePolicy,'Retain');}
        if(!taskReplacement&&!retainedReplacements.includes(id)&&!optionalRetainedReplacements.includes(id)&&!retainedLambdaVersionReplacements.includes(id)&&!replacedWatchdogResources.has(id))
          assert.deepEqual(ri[id],value,'existing resource identity changed: '+id);
      }
      for(const id of retainedReplacements)assert.notEqual(ri[id].physicalId,c.beforeInventory[id].physicalId,'workflow version was not renewed');
      for(const id of retainedLambdaVersionReplacements){
        assert.notEqual(ri[id].physicalId,c.beforeInventory[id].physicalId,'Lambda version was not renewed');
        const name=c.after.Resources[id].Properties.FunctionName.Ref,fn=c.after.Resources[name];assert.equal(fn.Type,'AWS::Lambda::Function');
        const base=`arn:aws:lambda:us-east-1:${c.account}:function:${fn.Properties.FunctionName}`;
        assert.match(c.beforeInventory[id].physicalId,new RegExp('^'+base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+':[1-9][0-9]{0,8}$'));
        assert.match(ri[id].physicalId,new RegExp('^'+base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+':[1-9][0-9]{0,8}$'));
      }
      if(p.phase==='pilot-watchdog'||p.phase==='pilot-watchdog-binding-recovery'||p.phase==='pilot-watchdog-rebind')assert.notEqual(ri[(c.effects as any).watchdogVersion].physicalId,c.beforeInventory[(c.effects as any).watchdogVersion].physicalId);
      await idle(ri,oi);const readback=await d.readback(ri,call);assert(readback.qualified&&readback.retained);save('readback',{readback,ri,oi});
      return {at:d.now(),templateHash:p.templateHash,otherStackHash:p.otherStackHash,planHash:pin,qualifiedReadbackHash:releaseHash(readback.qualified),
        retainedResourceReadbackHash:releaseHash(readback.retained),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};
    },
  };
}
